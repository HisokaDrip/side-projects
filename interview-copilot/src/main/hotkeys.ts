import { HOTKEYS } from '../shared/hotkeys';
import type { HotkeyAction, HotkeyStatus } from '../shared/types';
import type { Logger } from './log';

export interface ShortcutRegistry {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export class HotkeyManager {
  private statuses: HotkeyStatus[] = [];

  constructor(
    private readonly registry: ShortcutRegistry,
    private readonly handlers: Record<HotkeyAction, () => void>,
    private readonly logger: Logger
  ) {}

  registerAll(): HotkeyStatus[] {
    this.dispose();
    this.statuses = HOTKEYS.map((definition) => {
      let registered = false;
      try {
        registered = this.registry.register(definition.accelerator, () => {
          try {
            this.handlers[definition.action]();
          } catch (error) {
            this.logger.error(`hotkey ${definition.action} failed`, error);
          }
        });
      } catch (error) {
        this.logger.warn(`could not register ${definition.accelerator}`, error);
      }
      if (!registered) this.logger.warn(`hotkey unavailable: ${definition.accelerator}`);
      return { ...definition, registered };
    });
    return this.status();
  }

  status(): HotkeyStatus[] {
    return this.statuses.map((status) => ({ ...status }));
  }

  dispose(): void {
    for (const status of this.statuses) {
      if (!status.registered) continue;
      try {
        this.registry.unregister(status.accelerator);
      } catch (error) {
        this.logger.warn(`could not unregister ${status.accelerator}`, error);
      }
    }
    this.statuses = [];
  }
}
