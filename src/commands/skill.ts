import type { SkillLoader } from '../skills/loader';
import type { CommandHandler } from './index';

// 这些命令和提示词管道共用同一个 Set。这里改动它，下一次构建提示词时就能看到变化。
export function createSkillCommands(loader: SkillLoader, activeSkills: Set<string>): CommandHandler[] {
  return [
    // /skill 或 /skill list 只查看，不请求模型。
    cmd => {
      if (cmd !== '/skill' && cmd !== '/skill list' && cmd !== 'skill list') return false;
      const skills = loader.list();
      if (!skills.length) {
        console.log('[skills] 没有找到技能，请创建 .skills/<名称>/SKILL.md');
        return true;
      }
      console.log(`[skills] 共 ${skills.length} 个可用`);
      for (const skill of skills) {
        const status = activeSkills.has(skill.name) ? ' ✓ 已激活' : '';
        console.log(`  /${skill.name} — ${skill.description}${status}`);
        if (skill.whenToUse) console.log('    适用场景：' + skill.whenToUse);
      }
      return true;
    },

    // /skill load code-review 只激活技能，等用户下一轮提问再使用。
    cmd => {
      const match = cmd.match(/^\/skill\s+load\s+(\S+)$/);
      if (!match) return false;
      const name = match[1];
      if (!loader.get(name)) {
        console.log('[skills] 找不到技能 ' + name);
        return true;
      }
      activeSkills.add(name);
      console.log('[skills] 已激活 ' + name);
      return true;
    },

    // /skill unload code-review 只移除激活标记，磁盘上的文件仍在。
    cmd => {
      const match = cmd.match(/^\/skill\s+unload\s+(\S+)$/);
      if (!match) return false;
      const name = match[1];
      const removed = activeSkills.delete(name);
      console.log(removed ? '[skills] 已卸载 ' + name : '[skills] 未激活 ' + name);
      return true;
    },

    // /code-review 查看 src/rag 既激活技能，又立即开始一轮对话。
    async (cmd, { runTurn }) => {
      if (!cmd.startsWith('/')) return false;
      const name = cmd.slice(1).split(/\s+/)[0];
      const skill = loader.get(name);
      if (!skill) return false;
      if (!runTurn) throw new Error('执行技能需要连接聊天模型');

      // 先激活，再调用 runTurn。这样本轮组装系统提示时就能看到这份流程。
      activeSkills.add(name);
      console.log(`[skills] 已激活 ${name}，开始执行...`);
      const task = cmd.slice(name.length + 1).trim();
      const prompt = task ? `${skill.content}\n\n用户指令：${task}` : skill.content;
      await runTurn(prompt);
      return true;
    },
  ];
}
