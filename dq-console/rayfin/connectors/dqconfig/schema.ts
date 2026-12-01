import type { GraphQLBackedConnector } from '@microsoft/rayfin-connector-fabric-graphql';
import type { ConnectorConfig } from '@microsoft/rayfin-connectors';

import { DatasetEdit } from './DatasetEdit.js';
import { RemediationEdit } from './RemediationEdit.js';
import { RuleEdit } from './RuleEdit.js';

export { DatasetEdit } from './DatasetEdit.js';
export { RemediationEdit } from './RemediationEdit.js';
export { RuleEdit } from './RuleEdit.js';

export const connectorConfig = {
  connector: 'fabric-sqldatabase',
  operations: ['read', 'create'],
  entities: { DatasetEdit, RemediationEdit, RuleEdit },
} as const satisfies ConnectorConfig;

export type DqconfigSchema = GraphQLBackedConnector<
  {
    DatasetEdit: typeof DatasetEdit;
    RemediationEdit: typeof RemediationEdit;
    RuleEdit: typeof RuleEdit;
  },
  typeof connectorConfig
>;
