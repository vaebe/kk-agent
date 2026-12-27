import { consoleLog } from '../log';
import { parseArgument, takeWord, usage } from './parser';
import type { Command, CommandContext, CommandServices, DispatchResult } from './types';

interface Route {
  command: Command;
  path: string;
  spelling: string;
}

export class CommandRegistry {
  private routes = new Map<string, Route>();
  private roots: Command[] = [];
  private context: CommandContext;

  constructor(context: CommandServices) {
    this.context = { ...context, log: context.log ?? consoleLog };
  }

  has(name: string) {
    return this.routes.has(name.toLowerCase());
  }

  register(command: Command) {
    const pending = new Map<string, Route>();
    const add = (cmd: Command, path: string) => {
      for (const spelling of [path, ...(cmd.aliases ?? [])]) {
        const key = spelling.toLowerCase();
        if (this.has(spelling) || pending.has(key)) throw new Error('命令重复 /' + spelling);
        pending.set(key, { command: cmd, path, spelling });
      }
      for (const child of cmd.children ?? []) add(child, path + ' ' + child.name);
    };
    add(command, command.name);
    for (const [key, route] of pending) this.routes.set(key, route);
    this.roots.push(command);
  }

  list() {
    return this.roots.map((command) => ({
      name: command.name,
      description: command.description,
      usage: usage(command),
      confirmCompletion: command.confirmCompletion,
    }));
  }

  private find(path: string) {
    const route = this.routes.get(path.toLowerCase());
    if (route && (route.command.ignoreCase || route.spelling === path)) return route;
  }

  async dispatch(input: string, runTurn?: CommandContext['runTurn']): Promise<DispatchResult> {
    const text = input.trim();
    const slash = text.startsWith('/');
    const { word, rest: tail } = takeWord(slash ? text.slice(1) : text);
    if (!word || word.includes('/')) return 'chat';
    let route = this.find(word);
    if (!route) {
      if (!slash) return 'chat';
      this.context.log('未知命令 /' + word + '，输入 /help 查看命令');
      return 'handled';
    }

    let rest = tail;
    while (rest && route.command.children) {
      const next = takeWord(rest);
      const child = this.find(route.path + ' ' + next.word);
      if (!child) break;
      route = child;
      rest = next.rest;
    }

    // 无斜杠的写法逐条允许。比如 skill list 可以执行，skill load 仍是普通对话。
    const { command, path } = route;
    if (!slash && !command.allowBare) return 'chat';
    const argument = parseArgument(command.argument, rest);
    if (argument === undefined) {
      if (!slash && rest) return 'chat';
      this.context.log('用法 ' + usage(command, path));
      return 'handled';
    }
    const result = await command.execute({ ...this.context, runTurn }, argument);
    return result === 'exit' ? 'exit' : 'handled';
  }

  async complete(name: string, prefix: string) {
    let route = this.find(name);
    if (!route) return [];
    let rest = prefix.trimStart();
    // Pi 会替换命令后的整段文字，补全名称时要带上已输入的子命令。
    let before = '';
    while (route.command.children) {
      const { word, rest: tail } = takeWord(rest);
      if (word === rest) {
        return route.command.children
          .filter((child) => child.name.startsWith(word))
          .map((child) => ({
            label: child.name,
            description: child.description,
            value: before + child.name + (child.argument ? ' ' : ''),
          }));
      }
      route = this.find(route.path + ' ' + word);
      if (!route) return [];
      before += word + ' ';
      rest = tail;
    }
    const arg = route.command.argument;
    const values = arg?.choices ?? (await arg?.suggest?.()) ?? [];
    const query = arg?.kind === 'path' ? rest.replace(/^["']/, '') : rest;
    return values
      .filter((value) => value.toLowerCase().startsWith(query.toLowerCase()))
      .map((label) => ({ label, value: before + label }));
  }
}
