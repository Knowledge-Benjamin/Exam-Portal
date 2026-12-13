/**
 * Blocked MIME types for student file submissions
 * These are dangerous file types that could pose security risks
 */
export const BLOCKED_FILE_TYPES = new Set([
  // Executables
  'application/x-msdownload',
  'application/x-dosexec',
  'application/vnd.microsoft.portable-executable',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-sharedlib',
  'application/x-object',

  // Scripts
  'application/x-sh',
  'application/x-shellscript',
  'text/x-shellscript',
  'application/x-bat',
  'application/x-cmd',
  'application/x-cmdscript',
  'application/java-archive',
  'application/x-java-archive',
  // 'text/plain' intentionally allowed — specific plain text files are permitted

  // Archives that could contain executables
  'application/x-7z-compressed',
  'application/x-rar-compressed',

  // Active content
  'application/x-msaccess',
  'application/x-mspublisher',
  'application/x-mspowerpoint',
  'application/vnd.ms-powerpoint',
  'application/x-msproject',
  'application/x-visio',

  // Compiled binary code / system
  'application/x-msil',
  'application/x-iso9660-image',
  'application/x-vmdk',
  'application/x-qemu-disk',
]);

/**
 * Maximum file size for each student submission attachment (10 MB)
 */
import path from 'path';

export const MAX_SUBMISSION_FILE_SIZE_MB = 10;
export const MAX_SUBMISSION_FILES = 10;
const EXECUTABLE_MAGIC_NUMBERS = new Set([
  'feedface',
  'feedfacf',
  'cefaedfe',
  'cffaedfe',
  'cafebabe',
  'bebafeca',
]);

// Block only OS executables, installers, and system-level script runners
const BLOCKED_FILE_EXTENSIONS = new Set([
  '.exe', '.dll', '.sys', '.drv', '.ocx', '.bat', '.cmd', '.ps1', '.vbs', '.vbe',
  '.jse', '.js', '.ws', '.wsf', '.wsh', '.hta', '.apk', '.msi', '.msp', '.mst',
  '.com', '.scr', '.cpl', '.pif', '.application', '.gadget', '.psm1', '.psd1',
  '.jar', '.class', '.appx', '.msix', '.sh', '.bash', '.zsh', '.ksh', '.fish',
  '.so', '.dylib', '.elf', '.pyc', '.pyw', '.msc', '.reg', '.vb',
]);

/**
 * Check if a file extension is allowed for submission
 */
export function isFileExtensionAllowed(filename: string): boolean {
  const name = path.basename(filename).toLowerCase();
  const parts = name.split('.');
  return !parts.slice(1).some((part) => BLOCKED_FILE_EXTENSIONS.has(`.${part}`));
}

/**
 * Check if a file type is allowed for submission
 */
export function isFileTypeAllowed(mimeType: string): boolean {
  return !BLOCKED_FILE_TYPES.has(mimeType.toLowerCase().split(';')[0].trim());
}

export function isExecutableContent(buffer: Buffer): boolean {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return true;
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer.toString('ascii', 1, 4) === 'ELF') return true;
  if (buffer.subarray(0, 2).toString('ascii') === '#!') return true;

  const magic = buffer.subarray(0, 4).toString('hex').toLowerCase();
  return EXECUTABLE_MAGIC_NUMBERS.has(magic);
}

export function containsExecutableZipEntry(buffer: Buffer): boolean {
  const minEndRecordLength = 22;
  const maxCommentLength = 0xffff;
  const firstPossibleEndRecord = Math.max(0, buffer.length - minEndRecordLength - maxCommentLength);
  let endRecordOffset = -1;

  for (let offset = buffer.length - minEndRecordLength; offset >= firstPossibleEndRecord; offset -= 1) {
    if (
      buffer.readUInt32LE(offset) === 0x06054b50
      && offset + minEndRecordLength + buffer.readUInt16LE(offset + 20) <= buffer.length
    ) {
      endRecordOffset = offset;
      break;
    }
  }

  if (endRecordOffset < 0) return true;

  const entryCount = buffer.readUInt16LE(endRecordOffset + 10);
  const centralDirectorySize = buffer.readUInt32LE(endRecordOffset + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(endRecordOffset + 16);
  if (
    entryCount === 0xffff
    || centralDirectorySize === 0xffffffff
    || centralDirectoryOffset === 0xffffffff
  ) {
    return true;
  }

  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize;
  if (centralDirectoryEnd > endRecordOffset || centralDirectoryEnd > buffer.length) return true;

  let offset = centralDirectoryOffset;
  for (let entryIndex = 0; entryIndex < entryCount; entryIndex += 1) {
    if (offset + 46 > centralDirectoryEnd || buffer.readUInt32LE(offset) !== 0x02014b50) {
      return true;
    }

    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const entryEnd = offset + 46 + fileNameLength + extraLength + commentLength;
    if (entryEnd > centralDirectoryEnd) return true;

    const entryName = buffer.toString('utf8', offset + 46, offset + 46 + fileNameLength);
    const normalizedName = entryName.replace(/\\/g, '/');
    const fileName = normalizedName.slice(normalizedName.lastIndexOf('/') + 1);
    if (fileName && !isFileExtensionAllowed(fileName)) return true;

    offset = entryEnd;
  }

  return offset !== centralDirectoryEnd;
}

/**
 * Get human-readable reason for blocked file
 */
export function getBlockReason(mimeType: string): string {
  if (BLOCKED_FILE_TYPES.has(mimeType)) {
    return 'This file type is blocked for security reasons.';
  }
  return '';
}
