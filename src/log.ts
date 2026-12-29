// 命令和后台任务只交出一条消息，由当前界面决定显示位置。
export type Log = (message: string, error?: unknown, kind?: 'lifecycle' | 'plugin') => void;

export const consoleLog: Log = (message, error) => {
  if (error === undefined) console.log(message);
  else console.error(message, error);
};

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
