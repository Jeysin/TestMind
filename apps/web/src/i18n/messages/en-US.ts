import { enAuth } from './en/auth';
import { enCommon } from './en/common';
import { enData } from './en/data';
import { enEnums } from './en/enums';
import { enErrors } from './en/errors';
import { enGeneration } from './en/generation';
import { enLayout } from './en/layout';
import { enMembers } from './en/members';
import { enProjectAssets } from './en/project-assets';
import { enProjectRuns } from './en/project-runs';
import { enProjectUiPerf } from './en/project-ui-perf';
import { enProjects } from './en/projects';
import { enResources } from './en/resources';
import { enSettings } from './en/settings';
import { enTasks } from './en/tasks';
import { enWorkbench } from './en/workbench';

export const enUS: Record<string, string> = {
  ...enCommon,
  ...enErrors,
  ...enLayout,
  ...enAuth,
  ...enWorkbench,
  ...enProjects,
  ...enProjectAssets,
  ...enProjectRuns,
  ...enProjectUiPerf,
  ...enResources,
  ...enMembers,
  ...enSettings,
  ...enTasks,
  ...enEnums,
  ...enGeneration,
  ...enData,
};
