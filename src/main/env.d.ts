interface ImportMetaEnv {
  /** Optional: a Google OAuth client built into the installer (set as a GitHub Actions secret). */
  readonly MAIN_VITE_GOOGLE_CLIENT_ID?: string
  readonly MAIN_VITE_GOOGLE_CLIENT_SECRET?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
