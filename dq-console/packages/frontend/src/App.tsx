//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { DqModelSpike } from './DqModelSpike';
import { DqApp } from './dq/DqApp';

function App() {
  if (window.location.hash === '#dq-model-spike') {
    return <DqModelSpike />;
  }

  return <DqApp />;
}

export default App;
