export { hubspotConnector } from "./manifest.js";
export {
  addNote as hubspotAddNote,
  archiveRecord as hubspotArchiveRecord,
  ASK_BEFORE_CLOSING_PRESET as HUBSPOT_ASK_BEFORE_CLOSING_PRESET,
  createContact as hubspotCreateContact,
  emailDomain as hubspotEmailDomain,
  getRecord as hubspotGetRecord,
  NEVER_MOVE_PIPELINE_PRESET as HUBSPOT_NEVER_MOVE_PIPELINE_PRESET,
  objectTypeSchema as hubspotObjectTypeSchema,
  ONLY_OBJECT_TYPES_PRESET as HUBSPOT_ONLY_OBJECT_TYPES_PRESET,
  ONLY_PIPELINES_PRESET as HUBSPOT_ONLY_PIPELINES_PRESET,
  recordIdSchema as hubspotRecordIdSchema,
  resolvePipeline as resolveHubSpotPipeline,
  resolveStage as resolveHubSpotStage,
  searchRecords as hubspotSearchRecords,
  updateDeal as hubspotUpdateDeal,
  type HubSpotRecordUpstream,
  type HubSpotUpdateDealUpstream,
} from "./actions.js";
export * from "./client.js";
export { FakeHubSpotClient, FakeHubSpotExecutor, type FakeHubSpotNote, type FakeHubSpotWrite } from "./fake.js";
export {
  demoHubSpot,
  HUBSPOT_DEMO_IDS,
  HUBSPOT_DEMO_PIPELINES,
  HUBSPOT_DEMO_TENANT_DOMAINS,
  type HubSpotSeed,
  type SeedHubSpotRecord,
} from "./seed.js";
export { HUBSPOT_WORDING } from "./wording.js";
