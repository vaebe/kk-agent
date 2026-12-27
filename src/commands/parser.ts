import type { Argument, Command } from './types';

// 每次只取一个词，后面的技能任务可能包含换行、引号和连续空格。
export function takeWord(input: string) {
  const word = input.match(/^\S+/)?.[0] ?? '';
  return { word, rest: input.slice(word.length).trimStart() };
}

// undefined 表示参数不合法，空字符串表示合法的无参调用。
export function parseArgument(arg: Argument | undefined, input: string) {
  if (!arg) return input ? undefined : '';
  if (!input) return arg.optional ? '' : undefined;
  if (arg.kind === 'word' && /\s/.test(input)) return;
  if (arg.choices) return arg.choices.find((choice) => choice === input.toLowerCase());
  if (arg.kind === 'path' && (input.startsWith('"') || input.startsWith("'"))) {
    if (!input.endsWith(input[0])) return;
    return input.slice(1, -1) || undefined;
  }
  return input;
}

export function usage(command: Command, path = command.name): string {
  if (command.children) {
    const children = command.children.map((child) => usage(child, path + ' ' + child.name));
    return ['/' + path, ...children].join('、');
  }
  const names = [path, ...(command.aliases ?? [])].map((name) => '/' + name).join(' 或 ');
  const arg = command.argument;
  if (!arg) return names;
  const hint = arg.choices?.join(' | ') ?? arg.label;
  return names + (arg.optional ? ' [' + hint + ']' : ' <' + hint + '>');
}
