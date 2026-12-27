import type { SkillLoader } from '../skills/loader';
import type { CommandRegistry } from './registry';
import type { Command, CommandContext } from './types';

export function registerSkills(
  registry: CommandRegistry,
  loader: SkillLoader,
  active: Set<string>,
) {
  function list({ log }: CommandContext) {
    const skills = loader.list();
    if (!skills.length) return log('[skills] 没有找到技能，请创建 .skills/<名称>/SKILL.md');
    log(`[skills] 共 ${skills.length} 个可用`);
    for (const skill of skills) {
      const status = active.has(skill.name) ? ' ✓ 已激活' : '';
      log(`  ${skill.invocation} — ${skill.description}${status}`);
      if (skill.whenToUse) log('    适用场景：' + skill.whenToUse);
    }
  }

  const management: Command = {
    name: 'skill',
    description: '查看和管理技能',
    execute: list,
    children: [
      { name: 'list', description: '列出技能', allowBare: true, execute: list },
      {
        name: 'load',
        description: '激活技能',
        argument: {
          kind: 'word',
          label: '名称',
          suggest: () =>
            loader
              .list()
              .map((s) => s.name)
              .filter((name) => !active.has(name)),
        },
        execute({ log }, name) {
          if (!loader.get(name)) return log('[skills] 找不到技能 ' + name);
          active.add(name);
          log('[skills] 已激活 ' + name);
        },
      },
      {
        name: 'unload',
        description: '卸载技能',
        argument: { kind: 'word', label: '名称', suggest: () => Array.from(active) },
        execute({ log }, name) {
          log(active.delete(name) ? '[skills] 已卸载 ' + name : '[skills] 未激活 ' + name);
        },
      },
    ],
  };
  registry.register(management);

  // 内置命令和别名优先。技能列表和提示词共用实际可用的入口。
  const conflicts: string[] = [];
  for (const skill of loader.list()) {
    const { name, description, content } = skill;
    if (registry.has(name)) {
      skill.invocation = '/skill load ' + name;
      conflicts.push(skill.invocation);
      continue;
    }
    registry.register({
      name,
      description,
      argument: { kind: 'text', label: '任务', optional: true },
      async execute({ runTurn, log }, task) {
        if (!runTurn) throw new Error('执行技能需要连接聊天模型');
        active.add(name);
        log(`[skills] 已激活 ${name}，开始执行...`);
        await runTurn(task ? `${content}\n\n用户指令：${task}` : content);
      },
    });
  }
  if (conflicts.length) management.description += '，重名技能请用 ' + conflicts.join('、');
}
