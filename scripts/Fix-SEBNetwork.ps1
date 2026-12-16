$ErrorActionPreference = 'Stop'

$googleDns = @{
    IPv4 = @('8.8.8.8', '8.8.4.4')
    IPv6 = @('2001:4860:4860::8888', '2001:4860:4860::8844')
}
$dnsSnapshots = @()
$dnsChangeStarted = $false
$winsockResetAttempted = $false
$winsockResetSucceeded = $false
$restartAttempted = $false

function Get-OriginalDnsConfiguration {
    param(
        [Parameter(Mandatory = $true)] [string] $InterfaceGuid,
        [Parameter(Mandatory = $true)] [string] $InterfaceName,
        [Parameter(Mandatory = $true)] [ValidateSet('IPv4', 'IPv6')] [string] $AddressFamily
    )

    $serviceName = if ($AddressFamily -eq 'IPv4') { 'Tcpip' } else { 'Tcpip6' }
    $registryPath = 'HKLM:\SYSTEM\CurrentControlSet\Services\{0}\Parameters\Interfaces\{1}' -f $serviceName, $InterfaceGuid
    $configuredServers = (Get-ItemProperty -Path $registryPath -Name NameServer -ErrorAction SilentlyContinue).NameServer
    $servers = @()

    if (-not [string]::IsNullOrWhiteSpace([string] $configuredServers)) {
        $servers = @(([string] $configuredServers -split '[,\s;]+') | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }

    [pscustomobject] @{
        InterfaceName = $InterfaceName
        AddressFamily = $AddressFamily
        WasStatic = ($servers.Count -gt 0)
        ServerAddresses = $servers
    }
}

function Invoke-NetshDnsCommand {
    param(
        [Parameter(Mandatory = $true)] [string[]] $Arguments,
        [Parameter(Mandatory = $true)] [string] $Operation
    )

    & netsh.exe @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw ('{0} failed with exit code {1}.' -f $Operation, $LASTEXITCODE)
    }
}

function Set-InterfaceDnsServers {
    param(
        [Parameter(Mandatory = $true)] [string] $InterfaceName,
        [Parameter(Mandatory = $true)] [ValidateSet('IPv4', 'IPv6')] [string] $AddressFamily,
        [Parameter(Mandatory = $true)] [AllowEmptyCollection()] [string[]] $ServerAddresses,
        [switch] $UseDhcp
    )

    $netshFamily = $AddressFamily.ToLowerInvariant()
    $nameArgument = 'name="{0}"' -f $InterfaceName

    if ($UseDhcp -or $ServerAddresses.Count -eq 0) {
        Invoke-NetshDnsCommand `
            -Arguments @('interface', $netshFamily, 'set', 'dnsservers', $nameArgument, 'source=dhcp') `
            -Operation ('Restoring {0} DNS on {1}' -f $AddressFamily, $InterfaceName)
        return
    }

    Invoke-NetshDnsCommand `
        -Arguments @('interface', $netshFamily, 'set', 'dnsservers', $nameArgument, 'static', $ServerAddresses[0], 'primary', 'validate=no') `
        -Operation ('Setting primary {0} DNS on {1}' -f $AddressFamily, $InterfaceName)

    for ($index = 1; $index -lt $ServerAddresses.Count; $index++) {
        Invoke-NetshDnsCommand `
            -Arguments @('interface', $netshFamily, 'add', 'dnsservers', $nameArgument, $ServerAddresses[$index], ('index={0}' -f ($index + 1)), 'validate=no') `
            -Operation ('Adding {0} DNS on {1}' -f $AddressFamily, $InterfaceName)
    }
}

function Restore-DnsConfiguration {
    $restoreErrors = @()

    foreach ($snapshot in $dnsSnapshots) {
        try {
            Set-InterfaceDnsServers `
                -InterfaceName $snapshot.InterfaceName `
                -AddressFamily $snapshot.AddressFamily `
                -ServerAddresses $snapshot.ServerAddresses `
                -UseDhcp:(-not $snapshot.WasStatic)
        }
        catch {
            $restoreErrors += '{0} ({1}): {2}' -f $snapshot.InterfaceName, $snapshot.AddressFamily, $_.Exception.Message
        }
    }

    return $restoreErrors
}

try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Run this script using Fix-SEBNetwork.cmd so it can request Administrator permission.'
    }

    $adapters = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object { $_.Status -eq 'Up' })
    if ($adapters.Count -eq 0) {
        throw 'No connected physical network adapters were found. Connect to Wi-Fi or Ethernet and try again.'
    }

    foreach ($adapter in $adapters) {
        if (-not $adapter.InterfaceGuid) {
            throw ('Could not identify the network settings for adapter "{0}". No changes were made.' -f $adapter.Name)
        }

        $interfaceGuid = ([guid] $adapter.InterfaceGuid).ToString('B')
        foreach ($family in @('IPv4', 'IPv6')) {
            $dnsSnapshots += Get-OriginalDnsConfiguration `
                -InterfaceGuid $interfaceGuid `
                -InterfaceName $adapter.Name `
                -AddressFamily $family
        }
    }

    Write-Host ''
    Write-Host 'This will set Google DNS on connected physical network adapters, flush the DNS cache, reset Winsock, and restart Windows.' -ForegroundColor Yellow
    Write-Host 'VPN and virtual adapters will not be changed. Save open work before continuing.'
    Write-Host 'If a step fails, the script will stop and attempt to restore the previous DNS settings.'
    Write-Host 'A Winsock reset cannot be reliably rolled back if Windows reports an error during or after the reset.'
    Write-Host ''
    $confirmation = Read-Host 'Type CONTINUE to proceed'
    if ($confirmation -cne 'CONTINUE') {
        Write-Host 'Cancelled. No changes were made.'
        exit 2
    }

    Write-Host 'Flushing the DNS resolver cache...'
    & ipconfig.exe /flushdns
    if ($LASTEXITCODE -ne 0) {
        throw ('ipconfig /flushdns failed with exit code {0}.' -f $LASTEXITCODE)
    }

    foreach ($adapter in $adapters) {
        foreach ($family in @('IPv4', 'IPv6')) {
            Write-Host ('Setting {0} DNS on {1}...' -f $family, $adapter.Name)
            $dnsChangeStarted = $true
            Set-InterfaceDnsServers `
                -InterfaceName $adapter.Name `
                -AddressFamily $family `
                -ServerAddresses $googleDns[$family]
        }
    }

    Write-Host 'Resetting Winsock...'
    $winsockResetAttempted = $true
    & netsh.exe winsock reset
    if ($LASTEXITCODE -ne 0) {
        throw ('netsh winsock reset failed with exit code {0}.' -f $LASTEXITCODE)
    }
    $winsockResetSucceeded = $true

    Write-Host 'Scheduling restart...'
    $restartAttempted = $true
    & shutdown.exe /r /t 30 /c 'Network repair completed. Windows will restart to finish the Winsock reset.'
    if ($LASTEXITCODE -ne 0) {
        throw ('Windows could not schedule the restart (exit code {0}).' -f $LASTEXITCODE)
    }

    Write-Host ''
    Write-Host 'All commands succeeded. Windows will restart in 30 seconds.' -ForegroundColor Green
    exit 0
}
catch {
    Write-Host ''
    Write-Host ('ERROR: {0}' -f $_.Exception.Message) -ForegroundColor Red

    if ($restartAttempted) {
        & shutdown.exe /a
        if ($LASTEXITCODE -eq 0) {
            Write-Host 'Any pending restart was cancelled.' -ForegroundColor Yellow
        }
    }

    if ($dnsChangeStarted) {
        Write-Host 'Attempting to restore the DNS settings saved before the repair...' -ForegroundColor Yellow
        $restoreErrors = @(Restore-DnsConfiguration)
        if ($restoreErrors.Count -eq 0) {
            Write-Host 'Previous DNS settings were restored.' -ForegroundColor Green
        }
        else {
            Write-Host 'Some DNS settings could not be restored:' -ForegroundColor Red
            foreach ($restoreError in $restoreErrors) {
                Write-Host ('  {0}' -f $restoreError) -ForegroundColor Red
            }
        }
    }

    if ($winsockResetSucceeded) {
        Write-Host 'Winsock reset succeeded but cannot be automatically undone. Restart Windows manually to finish applying it.' -ForegroundColor Yellow
    }
    elseif ($winsockResetAttempted) {
        Write-Host 'Winsock reset may have partially applied and cannot be automatically undone. Restart Windows manually if network problems continue.' -ForegroundColor Yellow
    }

    exit 1
}
