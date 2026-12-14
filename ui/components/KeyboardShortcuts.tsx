import React from 'react';
import { observer } from 'mobx-react-lite';
import { Box } from '@mui/material';
import ModalSurface from './ModalSurface';
import { useStores } from '../store/store-container';
import { shortcutGroups } from '../utils/shortcuts';

/**
 * Every key in the app on one sheet, opened with `?` (or "Keyboard
 * Shortcuts" in the command palette). `?` again, Escape or a click outside
 * closes it. What it lists is in utils/shortcuts.ts.
 *
 * Keys look the way the command palette shows a command's key: the same
 * small bordered chip. Labels in the bar's own groups are the bar's own
 * words (select, where, order), so a key here reads like the button it
 * presses there.
 */
const Key = ({ children }: { children: string }) => (
  <Box
    component="kbd"
    sx={{
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 20,
      height: 20,
      px: 0.75,
      boxSizing: 'border-box',
      border: '1px solid var(--border-color)',
      borderBottomWidth: 2,
      borderRadius: '4px',
      backgroundColor: 'var(--node-column-bg)',
      color: 'var(--text-color)',
      fontFamily: 'var(--canvas-font)',
      fontSize: 'calc(11px * var(--text-scale, 1))',
      fontWeight: 600,
      lineHeight: 1,
      whiteSpace: 'nowrap',
    }}
  >
    {children}
  </Box>
);

const KeyboardShortcuts: React.FC<{ open: boolean; onClose: () => void }> = observer(({ open, onClose }) => {
  const { global } = useStores();
  const groups = shortcutGroups(global.vimMode);
  return (
    <ModalSurface
      open={open}
      onClose={onClose}
      aria-labelledby="keyboard-shortcuts-title"
      // `?` closes the sheet too; the global key handler doesn't see keys
      // inside a dialog's focus trap the same way, so the sheet listens itself.
      onKeyDown={e => {
        if (e.key === '?') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      surfaceSx={{
        width: 'min(820px, calc(100vw - 48px))',
        maxHeight: 'calc(100vh - 96px)',
        overflowY: 'auto',
        p: 3,
        fontFamily: 'var(--canvas-font)',
        color: 'var(--text-color)',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', mb: 2.5 }}>
        <Box
          component="h2"
          id="keyboard-shortcuts-title"
          sx={{ m: 0, fontSize: 'calc(16px * var(--text-scale, 1))', fontWeight: 600 }}
        >
          Keyboard shortcuts
        </Box>
        <Box sx={{ fontSize: 'calc(12px * var(--text-scale, 1))', color: 'var(--canvas-text-dim)' }}>
          <Key>?</Key> or <Key>Esc</Key> to close
        </Box>
      </Box>
      {/* Two columns, each one grid: its keys and its descriptions line up
          from group to group, and the key column is as wide as its widest key. */}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, columnGap: 5, alignItems: 'start' }}>
        {[groups.slice(0, 2), groups.slice(2)].map((column, c) => (
          <Box
            key={c}
            component="dl"
            sx={{ m: 0, display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 2, rowGap: 0.75 }}
          >
            {column.map((group, g) => (
              <React.Fragment key={group.title}>
                <Box
                  component="h3"
                  sx={{
                    gridColumn: '1 / -1',
                    m: 0,
                    mt: g === 0 ? 0 : 2,
                    mb: 0.25,
                    pb: 0.5,
                    fontSize: 'calc(12px * var(--text-scale, 1))',
                    fontWeight: 600,
                    color: 'var(--canvas-text-dim)',
                    borderBottom: '1px solid var(--border-color)',
                  }}
                >
                  {group.title}
                </Box>
                {group.shortcuts.map(s => (
                  <React.Fragment key={s.label}>
                    <Box component="dt" sx={{ display: 'flex', gap: 0.5, alignItems: 'center', justifySelf: 'end' }}>
                      {s.keys.map(k => (
                        <Key key={k}>{k}</Key>
                      ))}
                    </Box>
                    <Box
                      component="dd"
                      sx={{ m: 0, alignSelf: 'center', fontSize: 'calc(13px * var(--text-scale, 1))', lineHeight: 1.35 }}
                    >
                      {s.label}
                    </Box>
                  </React.Fragment>
                ))}
              </React.Fragment>
            ))}
          </Box>
        ))}
      </Box>
    </ModalSurface>
  );
});

export default KeyboardShortcuts;
