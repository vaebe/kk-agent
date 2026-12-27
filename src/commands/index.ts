import type { SkillLoader } from '../skills/loader';
import { contextCommands } from './context';
import { dreamCommand } from './dream';
import { memoryCommands } from './memory';
import { ragCommands } from './rag';
import { CommandRegistry } from './registry';
import { registerSkills } from './skill';
import { systemCommands } from './system';
import type { Command, CommandServices } from './types';

interface CommandOptions extends CommandServices {
  skills?: { loader: SkillLoader; active: Set<string> };
  extra?: Command[];
}

export function createCommands({ skills, extra = [], ...context }: CommandOptions) {
  const registry = new CommandRegistry(context);
  const builtins = [
    ...systemCommands(registry),
    ...contextCommands,
    ...memoryCommands,
    dreamCommand,
    ...ragCommands,
    ...extra,
  ];
  for (const command of builtins) registry.register(command);
  if (skills) registerSkills(registry, skills.loader, skills.active);
  return registry;
}
