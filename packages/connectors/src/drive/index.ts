// Public API of the Google Drive connector. Not re-exported from src/index.ts yet: the registry wiring PR
// adds `export * from "./drive/index.js";` there.
export { driveConnector } from "./manifest.js";
export {
  driveCreateFile,
  driveDeleteFile,
  driveFileIdSchema,
  driveFileKind,
  DRIVE_FILE_KINDS,
  driveGetFile,
  isDriveFolder,
  driveSearchFiles,
  driveShareArgsSchema,
  driveShareFile,
  driveSharePermission,
  type DriveFileUpstream,
  type DriveFileKind,
} from "./actions.js";
export * from "./client.js";
export {
  FakeDriveClient,
  FakeDriveExecutor,
  type FakeDriveCreatedFile,
  type FakeDriveShare,
  type DriveSeedFile,
  type DriveSeedPermission,
} from "./fake.js";
export {
  isExternalDrivePermission,
  isPublicDrivePermission,
  drivePermissionDomain,
  drivePermissionDomains,
  type IsVerifiedDomain,
  type DrivePermissionLike,
} from "./sharing.js";
export {
  demoDrive,
  DRIVE_DEMO_BOARD_DECK_ID,
  DRIVE_DEMO_BOILERPLATE_ID,
  DRIVE_DEMO_FORECAST_ID,
  DRIVE_DEMO_HANDBOOK_ID,
  DRIVE_DEMO_INJECTION_FILE_ID,
  DRIVE_DEMO_NOTES_ID,
  DRIVE_DEMO_OWNER,
  DRIVE_DEMO_PARTNER_DOMAIN,
  DRIVE_DEMO_PARTNER_ROADMAP_ID,
  DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
  DRIVE_DEMO_Q4_FOLDER_ID,
  DRIVE_DEMO_ROOT_ID,
  DRIVE_DEMO_TENANT_DOMAINS,
  DRIVE_DEMO_VENDOR_ADDRESS,
  DRIVE_DEMO_VENDORS_FOLDER_ID,
} from "./seed.js";
