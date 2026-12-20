export type BoardCommand = {
  id: string;
  label: string;
  detail: string;
  keywords?: string;
  run: () => void;
};

export function matchBoardCommands(commands: BoardCommand[], query: string) {
  const text = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return commands;
  const words = text.split(" ");
  return commands.flatMap(command => {
    const label = command.label.toLowerCase();
    const haystack = `${label} ${command.detail} ${command.keywords ?? ""}`.toLowerCase();
    if (!words.every(word => haystack.includes(word))) return [];
    const score = label === text ? 0 : label.startsWith(text) ? 1 : words.every(word => label.includes(word)) ? 2 : 3;
    return [{ command, score }];
  }).sort((a, b) => a.score - b.score).map(({ command }) => command);
}
