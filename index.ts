import { registerRootComponent } from 'expo';
import React from 'react';

import App from './App';
import ErrorBoundary from './src/components/ErrorBoundary';

// The error boundary shows what went wrong (and offers to clear the saved queue) instead of closing the app.
function Root() {
  return React.createElement(ErrorBoundary, null, React.createElement(App));
}

registerRootComponent(Root);
