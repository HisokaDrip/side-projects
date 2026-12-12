/// <reference types="vite/client" />

import type { CopilotApi } from '../../shared/api';

declare global {
  interface Window {
    copilot: CopilotApi;
  }
}
