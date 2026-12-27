import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SkillDefinition {
  name: string;
  invocation: string;
  description: string;
  whenToUse?: string;
  content: string;
  dirPath: string;
}

export class SkillLoader {
  // Map 保存所有找到的技能，输入 /code-review 时可以按名称取出对应的说明书。
  private skills = new Map<string, SkillDefinition>();

  constructor(private readonly baseDir = '.') {}

  // 启动时把文件读进内存。哪些内容发给模型，由 buildPromptSection 决定。
  load(): SkillDefinition[] {
    this.skills.clear();
    const skillsDir = join(this.baseDir, '.skills');
    if (!existsSync(skillsDir)) return [];

    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dirPath = join(skillsDir, entry.name);
      const file = join(dirPath, 'SKILL.md');
      if (!existsSync(file)) continue;

      // 目录名就是命令名。例如 .skills/code-review/SKILL.md 对应 /code-review。
      const parsed = this.parseFrontmatter(readFileSync(file, 'utf8'));
      this.skills.set(entry.name, {
        name: entry.name,
        invocation: `/${entry.name}`,
        dirPath,
        ...parsed,
      });
    }
    return this.list();
  }

  list() {
    return Array.from(this.skills.values());
  }

  get(name: string) {
    return this.skills.get(name);
  }

  buildPromptSection(activeSkills: Set<string>): string | null {
    if (!this.skills.size) return null;
    const lines: string[] = [];

    // 已激活的技能要让模型照着做，所以放入完整正文。
    for (const name of activeSkills) {
      const skill = this.get(name);
      if (skill) lines.push(`[激活的 Skill: ${name}]`, skill.content, '');
    }

    // 其他技能只列简介，避免每轮都为用不到的流程消耗 Token。
    const available = this.list().filter((skill) => !activeSkills.has(skill.name));
    if (available.length) {
      lines.push('可用的 Skills（输入 /skill load <name> 激活）：');
      for (const skill of available) {
        const hint = skill.whenToUse ? `（适用场景：${skill.whenToUse}）` : '';
        lines.push(`  ${skill.invocation} — ${skill.description}${hint}`);
      }
    }
    return lines.join('\n');
  }

  // 两行 --- 之间叫 frontmatter，记录简介和适用场景。后面的 Markdown 才是具体流程。
  private parseFrontmatter(raw: string) {
    const match = raw.replaceAll('\r\n', '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!match) return { description: '', content: raw };

    const [, header, body] = match;
    const fields: Record<string, string> = {};
    for (const line of header.split('\n')) {
      // 只按第一个冒号拆开，描述里也可以写冒号。
      const colon = line.indexOf(':');
      if (colon < 1) continue;
      const key = line.slice(0, colon).trim();
      let value = line.slice(colon + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      fields[key] = value;
    }
    return {
      description: fields.description || '',
      whenToUse: fields.when_to_use,
      content: body.trim(),
    };
  }
}
