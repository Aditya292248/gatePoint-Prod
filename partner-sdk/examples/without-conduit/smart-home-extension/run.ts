import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  DEFAULT_AUTOMATION_CONFIG,
  DEFAULT_SMART_HOME_PLAN,
  runSmartHomeAutomation,
  type AutomationConfig,
  type SmartHomePlan,
} from './agent.js';

const loadPlanOverride = (): Partial<SmartHomePlan> | undefined => {
  const planFile = process.env.SMART_HOME_PLAN_FILE;
  if (!planFile) {
    return undefined;
  }

  const absolute = resolve(planFile);
  if (!existsSync(absolute)) {
    throw new Error(`Plan override file not found at ${absolute}`);
  }

  const raw = readFileSync(absolute, 'utf8');
  return JSON.parse(raw) as Partial<SmartHomePlan>;
};

const coerceBoolean = (value: string | undefined): boolean | undefined => {
  if (typeof value === 'undefined') {
    return undefined;
  }

  if (value === 'true') {
    return true;
  }

  if (value === 'false') {
    return false;
  }

  throw new Error(
    `Expected SMART_HOME_DRY_RUN to be "true" or "false" when set. Received "${value}" instead.`,
  );
};

const planOverride = loadPlanOverride();
const configOverrides: Partial<AutomationConfig> = {
  apiBaseUrl: process.env.SMART_HOME_API_BASE_URL ?? undefined,
  currency: process.env.SMART_HOME_CURRENCY ?? undefined,
  dryRun: coerceBoolean(process.env.SMART_HOME_DRY_RUN),
};

const plan = planOverride ? ({
  ...DEFAULT_SMART_HOME_PLAN,
  ...planOverride,
  fridge: { ...DEFAULT_SMART_HOME_PLAN.fridge, ...planOverride.fridge },
  tesla: { ...DEFAULT_SMART_HOME_PLAN.tesla, ...planOverride.tesla },
  dishwasher: { ...DEFAULT_SMART_HOME_PLAN.dishwasher, ...planOverride.dishwasher },
  laundry: { ...DEFAULT_SMART_HOME_PLAN.laundry, ...planOverride.laundry },
  cleaning: { ...DEFAULT_SMART_HOME_PLAN.cleaning, ...planOverride.cleaning },
} satisfies SmartHomePlan) : DEFAULT_SMART_HOME_PLAN;

const config: AutomationConfig = {
  ...DEFAULT_AUTOMATION_CONFIG,
  ...configOverrides,
  endpoints: {
    ...DEFAULT_AUTOMATION_CONFIG.endpoints,
    ...(configOverrides.endpoints ?? {}),
  },
};

const summary = await runSmartHomeAutomation(plan, config);
console.log(JSON.stringify(summary, null, 2));
