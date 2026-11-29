/**
 * Client-side environment configuration.
 * All values are sourced from Vite env vars (set in .env or the Render dashboard).
 * No URL is hardcoded here — configure the variables in your environment.
 */

/** Base URL for the backend API  (e.g. https://exam-portal-backend-rwk8.onrender.com/api) */
export const API_URL: string = import.meta.env.VITE_API_URL || '/api';

/**
 * Base URL for the Multitech ERP web system.
 * Set VITE_ERP_URL in your .env file or Render environment variables.
 * Example: https://www.multitech.ac.ug
 */
export const ERP_URL: string = import.meta.env.VITE_ERP_URL || '';
