// #region rayfin:app-owned — copied verbatim by the Rayfin CLI; edit freely.
//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type {
  ConnectorConfigs,
  ConnectorsRuntime,
} from '@microsoft/rayfin-connectors';
// #endregion rayfin:app-owned

import { fabricSemanticModel } from '@microsoft/rayfin-connector-fabric-semanticmodel';

import { connectorConfig as dqmodelConfig, type DqmodelSchema as dqmodelSchema } from '../../../../rayfin/connectors/dqmodel/schema';
import { connectorConfig as dqconfigConfig, type DqconfigSchema as dqconfigSchema } from '../../../../rayfin/connectors/dqconfig/schema';

export type AppConnectorsSchema = {
  'dqmodel': dqmodelSchema;
  'dqconfig': dqconfigSchema;
};

export const connectorConfigs = {
  'dqmodel': dqmodelConfig,
  'dqconfig': dqconfigConfig,
} satisfies ConnectorConfigs<AppConnectorsSchema>;

export const connectorRuntimes: ConnectorsRuntime = {
  'dqmodel': fabricSemanticModel(),
};
