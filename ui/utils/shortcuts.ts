// What the keyboard shortcuts sheet lists (components/KeyboardShortcuts.tsx,
// opened with `?`). The keys that work anywhere come from the registry in
// keybindings.ts, so they never drift from it. The canvas's bare keys live
// in hooks/useCanvasKeybindings.ts, which has no registry: list a new
// canvas key here when you add it there.

import { MORE_ACTIONS } from '../store/canvas/canvas.model';
import { createKeybindingDisplay, KEYBINDINGS } from './keybindings';

/** One line of the sheet: the keys (any one of them works) and what they do. */
export type Shortcut = { keys: string[]; label: string };
export type ShortcutGroup = { title: string; shortcuts: Shortcut[] };

/** Every advertised key in the registry, once per command. */
const anywhere = (): Shortcut[] => {
  const seen = new Set<string>();
  return KEYBINDINGS.filter(k => k.commandId && k.display && k.commandId !== 'keyboard-shortcuts').flatMap(k => {
    if (seen.has(k.commandId!)) return [];
    seen.add(k.commandId!);
    return [{ keys: [k.display], label: k.description }];
  });
};

const barKey = (action: string) => MORE_ACTIONS.find(a => a.action === action)!;

export const shortcutGroups = (vimMode: boolean): ShortcutGroup[] => [
  { title: 'Anywhere', shortcuts: [...anywhere(), { keys: ['?'], label: 'These shortcuts' }] },
  {
    title: 'On the canvas',
    shortcuts: [
      { keys: vimMode ? ['↓', 'j'] : ['↓'], label: 'Next table' },
      { keys: vimMode ? ['↑', 'k'] : ['↑'], label: 'Previous table' },
      { keys: ['Shift+J', 'Shift+K'], label: 'Step through every part of the query' },
      { keys: ['Enter'], label: 'Open the part you stepped to' },
      { keys: ['x', 'Delete'], label: 'Remove the table, or the part you stepped to' },
      { keys: ['e'], label: 'Expand or collapse a nested query' },
      { keys: [']', '['], label: 'Next or previous expression in the tab' },
      { keys: [':'], label: 'Go to the Pine panel' },
      { keys: ['n'], label: 'Write the note at the top' },
      { keys: ['u', createKeybindingDisplay(['ctrl'], 'Z')], label: 'Undo' },
      { keys: ['Shift+U', createKeybindingDisplay(['ctrl', 'shift'], 'Z')], label: 'Redo' },
      { keys: [createKeybindingDisplay(['ctrl'], '+'), createKeybindingDisplay(['ctrl'], '-')], label: 'Zoom in or out. The scroll wheel zooms too' },
      { keys: ['Drag'], label: 'Move around: drag empty canvas with either button' },
      { keys: ['Shift+Drag'], label: 'Select several tables' },
    ],
  },
  {
    title: 'In the bar',
    shortcuts: [
      { keys: ['i', '|'], label: 'join' },
      { keys: ['s'], label: 'select' },
      { keys: ['w'], label: 'where' },
      ...['order', 'group', 'limit', 'path', 'count', 'name', 'query'].map(action => ({
        keys: [barKey(action).key],
        label: barKey(action).label,
      })),
      { keys: ['>'], label: 'more actions' },
    ],
  },
  {
    title: 'With more actions open',
    shortcuts: [
      ...['traverse', 'unnest', 'describe', 'references'].map(action => ({
        keys: [barKey(action).key],
        label: barKey(action).label,
      })),
      { keys: ['<', 'Esc'], label: 'fewer actions' },
    ],
  },
  {
    title: 'In a list',
    shortcuts: [
      { keys: ['↓', 'Tab'], label: 'Next item' },
      { keys: ['↑', 'Shift+Tab'], label: 'Previous item' },
      { keys: ['Enter', ','], label: 'Pick it. A comma keeps the list open for the next' },
      { keys: ['Esc'], label: 'Close the list' },
    ],
  },
];
