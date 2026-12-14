import CheckIcon from '@mui/icons-material/Check';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditIcon from '@mui/icons-material/Edit';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import RefreshIcon from '@mui/icons-material/Refresh';
import SecurityIcon from '@mui/icons-material/Security';
import SmartToy from '@mui/icons-material/SmartToy';
import SmartToyOutlined from '@mui/icons-material/SmartToyOutlined';
import BoltIcon from '@mui/icons-material/Bolt';
import AddIcon from '@mui/icons-material/Add';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import {
  Alert,
  Box,
  Button,
  IconButton,
  InputAdornment,
  MenuItem,
  Popover,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useStores } from '../../store/store-container';
import { CONNECTION_COLOR_PALETTE, isDesktop, isPlayground } from '../../store/util';
import type { GlobalStore } from '../../store/global.store';
import { buildConnectionString, parseConnectionString } from '../../utils/connectionString';
import ConfirmDialog from '../ConfirmDialog';
import { agentAccessOf } from '../../store/client';
import AgentAccessSettings from './AgentAccessSettings';

// Every action that is a text button: in the accent colour, so it reads as
// something to click, with its standard icon before the label where it has
// one. Delete too: its red lives in the dialog it opens.
const actionSx = { textTransform: 'none', color: 'var(--primary-color)', px: 0.75, fontSize: 13 } as const;
const actionIconSx = { fontSize: 16 } as const;

const DB_TYPES = [
  { value: 'postgres', label: 'PostgreSQL', defaultPort: '5432' },
  { value: 'mysql', label: 'MySQL', defaultPort: '3306' },
  // A local file: no server, so no port, user or password. Desktop only --
  // pine-lang refuses it from any server beamlynx-desktop didn't start.
  { value: 'sqlite', label: 'SQLite', defaultPort: '' },
] as const;
type DbTypeValue = (typeof DB_TYPES)[number]['value'];

const fieldSx = {
  '& .MuiInputLabel-root': { color: 'var(--text-color)' },
  '& .MuiInputLabel-root.Mui-focused': { color: 'var(--primary-color)' },
  '& .MuiOutlinedInput-root': {
    color: 'var(--text-color)',
    '& fieldset': { borderColor: 'var(--border-color)' },
    '&:hover fieldset': { borderColor: 'var(--text-color)' },
    '&.Mui-focused fieldset': { borderColor: 'var(--primary-color)' },
  },
};

const SecurityNotice = ({ persistenceAvailable }: { persistenceAvailable?: boolean }) => {
  // Desktop's normal case (persistence available) is the expected default,
  // not an exception worth a standing notice -- only the cases where
  // behavior deviates from that (nothing persisted at all, or persistence
  // unavailable on this device) are worth surfacing here.
  if (isDesktop() && persistenceAvailable !== false) {
    return null;
  }

  const message = !isDesktop()
    ? 'Pine never stores credentials. Your connection details are securely held in memory only for the duration of the server session.'
    : "This device has no secure OS credential storage available, so connections can't be saved between sessions — you'll need to re-enter details each time you restart the app.";

  return (
    <Box
      sx={{
        border: '1px solid var(--border-color)',
        borderRadius: 1,
        p: 2,
        mb: 2,
        bgcolor: 'var(--node-column-bg)',
        display: 'flex',
        alignItems: 'center',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start' }}>
        <SecurityIcon sx={{ fontSize: 20, mr: 1, color: 'var(--icon-color)' }} />
        <Typography variant="caption" sx={{ color: 'var(--text-color)' }}>
          {message}
        </Typography>
      </Box>
    </Box>
  );
};

/**
 * Connects the active tab to the sample shop (GlobalStore.connectSampleDatabase).
 * Offered while there are no connections, beside Add connection.
 */
const SampleDatabaseButton = observer(() => {
  const { global } = useStores();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const open = async () => {
    if (opening) return;
    setOpening(true);
    setError('');
    try {
      await global.connectSampleDatabase();
    } catch (e) {
      setError((e as Error)?.message ?? 'The sample database could not be opened.');
    } finally {
      setOpening(false);
    }
  };
  return (
    <>
      <Button size="small" onClick={open} disabled={opening || !global.pineConnected} sx={actionSx}>
        {opening ? 'Opening…' : 'Try the sample shop'}
      </Button>
      {error && (
        <Typography variant="caption" sx={{ color: 'var(--text-warning-color)', flexBasis: '100%' }}>
          {error}
        </Typography>
      )}
    </>
  );
});

/**
 * Add-a-connection form -- was the entirety of pages/settings.tsx, now the
 * "add" sub-view of the Connections settings section. ConnectionsSection
 * below opens it with `reconnectHint` when a saved profile's password failed
 * to decrypt (see DecryptionFailedError), so the user only re-enters the
 * password instead of retyping the whole form.
 */
type ReconnectHint = NonNullable<GlobalStore['reconnectHint']>;

const AddConnectionForm = ({
  onDone,
  reconnectHint,
}: {
  onDone: () => void;
  reconnectHint: ReconnectHint | null;
}) => {
  const { global } = useStores();
  const [dbType, setDbType] = useState<DbTypeValue>(reconnectHint?.dbType ?? 'postgres');
  const [dbHost, setDbHost] = useState(reconnectHint?.dbHost ?? '');
  const [dbPort, setDbPort] = useState(reconnectHint?.dbPort ?? DB_TYPES[0].defaultPort);
  const [dbName, setDbName] = useState(reconnectHint?.dbName ?? '');
  const [dbUser, setDbUser] = useState(reconnectHint?.dbUser ?? '');
  const [dbPassword, setDbPassword] = useState('');
  // Desktop-only: browser mode has nowhere to persist a custom name (see
  // ConnectionsSection's rename affordance below), so there's nothing for
  // this field to do there.
  const [label, setLabel] = useState('');
  const [connectionString, setConnectionString] = useState('');
  const [connectionStringError, setConnectionStringError] = useState('');
  const [showConnectionString, setShowConnectionString] = useState(false);
  const [mode, setMode] = useState<'fields' | 'string'>('fields');
  const [error, setError] = useState(
    reconnectHint
      ? "Couldn't unlock the saved password for this connection — please re-enter it."
      : '',
  );
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState(false);
  const testRun = useRef(0);

  const isSqlite = dbType === 'sqlite';
  const dbTypeOptions = isDesktop() ? DB_TYPES : DB_TYPES.filter(t => t.value !== 'sqlite');
  // A desktop build that predates SQLite has no file chooser; the path can
  // still be typed.
  const canBrowse = typeof window !== 'undefined' && !!window.beamlynxDesktop?.credentials.pickSqliteFile;

  const handleDbTypeChange = (value: DbTypeValue) => {
    setDbType(value);
    setDbPort(DB_TYPES.find(t => t.value === value)?.defaultPort ?? '');
    if (isSqlite || value === 'sqlite') {
      // `Database name` is a file path for SQLite: one is never a valid name
      // for a server database, nor the other way round.
      setDbName('');
    }
    if (value === 'sqlite') {
      setDbHost('');
      setDbUser('');
      setDbPassword('');
    }
  };

  const handleBrowse = async () => {
    const path = await window.beamlynxDesktop?.credentials.pickSqliteFile?.();
    if (path) {
      setDbName(path);
      setError('');
    }
  };

  const handleConnectionStringChange = (value: string) => {
    setConnectionString(value);

    if (!value.trim()) {
      setConnectionStringError('');
      return;
    }

    try {
      const parsed = parseConnectionString(value);
      setDbUser(parsed.dbUser);
      setDbPassword(parsed.dbPassword);
      setDbHost(parsed.dbHost);
      setDbPort(parsed.dbPort);
      setDbName(parsed.dbName);
      setDbType(parsed.dbType);
      setConnectionStringError('');
    } catch (parseError) {
      // Only surface the error once the string looks like a connection string;
      // otherwise every keystroke of a partial paste flashes an error.
      if (value.includes('://')) {
        setConnectionStringError((parseError as Error).message);
      } else {
        setConnectionStringError('');
      }
    }
  };

  // Entering the "Connection string" tab regenerates the string from
  // whatever's currently in the fields, so the two stay in sync in both
  // directions -- typing a string already flows into the fields on every
  // keystroke (handleConnectionStringChange above); this is the other
  // direction, fields -> string. Deliberately only on tab entry, not a
  // useEffect keyed on the field state: that would also fire while the
  // string tab is open and being typed into, clobbering the string mid-edit
  // with a version rebuilt from fields the string itself hasn't updated yet.
  const handleModeChange = (value: 'fields' | 'string') => {
    setMode(value);
    if (value === 'string') {
      setConnectionString(buildConnectionString({ dbType, dbHost, dbPort, dbName, dbUser, dbPassword }));
      setConnectionStringError('');
    }
  };

  const params = () => ({
    dbHost: isSqlite ? '' : dbHost,
    dbPort: isSqlite ? '' : dbPort,
    dbName: isSqlite ? dbName.trim() : dbName,
    dbUser: isSqlite ? '' : dbUser,
    dbPassword: isSqlite ? '' : dbPassword,
    dbType,
  });

  // A test result belongs to the values it was run on: editing any of
  // them clears it, so "Connection works" never describes other values.
  useEffect(() => {
    testRun.current++;
    setTested(false);
  }, [dbType, dbHost, dbPort, dbName, dbUser, dbPassword]);

  const handleTest = async () => {
    if (connected || connecting || testing) {
      return;
    }
    // Read when the button is pressed, so a result that arrives after an
    // edit doesn't claim the edited values work.
    const run = ++testRun.current;
    try {
      setTesting(true);
      setTested(false);
      setError('');
      await global.testConnection(params());
      if (run === testRun.current) setTested(true);
    } catch (error) {
      if (run === testRun.current) setError((error as Error)?.message ?? 'Unknown error');
    } finally {
      setTesting(false);
    }
  };

  const handleConnect = async () => {
    if (connected || connecting || testing) {
      return;
    }
    try {
      setConnecting(true);
      setTested(false);
      const connectionId = await global.connect({
        ...params(),
        label: label.trim() || undefined,
      });
      console.debug('Database connection created with ID:', connectionId);
      setError('');
      setConnected(true);

      // Wait for 1 second, then return to the connection list.
      setTimeout(onDone, 1000);
    } catch (error) {
      const message = (error as Error)?.message ?? 'Unknown error';
      setError(message);
    } finally {
      setConnecting(false);
    }
  };

  return (
    <Box
      component="form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        handleConnect();
      }}
      sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}
    >
      {/* Only the fields scroll -- Cancel, Test and Save stay pinned below as a
          fixed footer (same pattern as the connections list's "+ Add"
          button) so the primary action is never a scroll away. */}
      <Box className="styled-scrollbar" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', pr: 1.5 }}>
        {!connected && !tested && !error && (
          <SecurityNotice persistenceAvailable={global.credentialsStatus?.persistenceAvailable} />
        )}
        {(connected || tested) && !error && (
          <Alert
            severity="success"
            sx={{
              mb: 2,
              '&.MuiAlert-standardSuccess': {
                backgroundColor: '#e8f5e8',
                border: '1px solid var(--icon-color-highlight)',
                color: '#2e7d32',
                '& .MuiAlert-icon': { color: 'var(--icon-color-highlight)' },
              },
              '[data-theme="dark"] &': {
                backgroundColor: 'var(--node-column-bg)',
                border: '1px solid var(--icon-color-highlight)',
                color: 'var(--text-color)',
                '& .MuiAlert-icon': { color: 'var(--icon-color-highlight)' },
              },
            }}
          >
            {connected ? 'Saved and connected.' : 'Connection works. Save it to start querying.'}
          </Alert>
        )}
        {(error || connectionStringError) && (
          <Alert
            severity="error"
            sx={{
              mb: 2,
              '&.MuiAlert-standardError': {
                backgroundColor: 'var(--text-warning-color)',
                color: '#ffffff',
                '& .MuiAlert-icon': { color: '#ffffff' },
              },
              '[data-theme="dark"] &': {
                backgroundColor: 'var(--node-column-bg)',
                border: '1px solid var(--text-warning-color)',
                color: 'var(--text-color)',
                '& .MuiAlert-icon': { color: 'var(--text-warning-color)' },
              },
            }}
          >
            {error || connectionStringError}
          </Alert>
        )}

        {isDesktop() && (
          <TextField
            fullWidth
            margin="dense"
            label="Connection name"
            id="db-label"
            name="label"
            autoComplete="off"
            placeholder="e.g. Production orders"
            helperText={`Optional -- defaults to ${
              isSqlite ? 'the file name' : 'the username@host:port/database'
            } if left blank.`}
            value={label}
            onChange={e => setLabel(e.target.value)}
            disabled={connected}
            sx={{ ...fieldSx, mb: 1 }}
          />
        )}

        <Tabs value={mode} onChange={(_e, v) => handleModeChange(v)} sx={{ mb: 2, minHeight: 36 }}>
          <Tab label="Fields" value="fields" sx={{ minHeight: 36 }} />
          <Tab label="Connection string" value="string" sx={{ minHeight: 36 }} />
        </Tabs>

        {mode === 'fields' ? (
          <>
            <TextField
              select
              fullWidth
              margin="dense"
              label="Database type"
              id="db-type"
              name="db-type"
              value={dbType}
              onChange={e => handleDbTypeChange(e.target.value as DbTypeValue)}
              disabled={connected}
              sx={fieldSx}
            >
              {dbTypeOptions.map(({ value, label }) => (
                <MenuItem key={value} value={value}>
                  {label}
                </MenuItem>
              ))}
            </TextField>
            {isSqlite ? (
              <TextField
                fullWidth
                margin="dense"
                label="Database file"
                id="db-file"
                name="database-file"
                autoComplete="off"
                placeholder="/path/to/database.db"
                helperText="The absolute path of an existing SQLite file on this computer."
                value={dbName}
                onChange={e => setDbName(e.target.value)}
                disabled={connected}
                slotProps={{
                  input: {
                    endAdornment: canBrowse ? (
                      <InputAdornment position="end">
                        <Button
                          type="button"
                          size="small"
                          onClick={handleBrowse}
                          disabled={connected}
                          sx={{ color: 'var(--primary-color)' }}
                        >
                          Browse…
                        </Button>
                      </InputAdornment>
                    ) : undefined,
                  },
                }}
                sx={fieldSx}
              />
            ) : (
              <>
            <TextField
              fullWidth
              margin="dense"
              label="Port"
              id="db-port"
              name="port"
              autoComplete="off"
              value={dbPort}
              onChange={e => setDbPort(e.target.value)}
              disabled={connected}
              sx={fieldSx}
            />
            <TextField
              fullWidth
              margin="dense"
              label="Username"
              id="db-username"
              name="username"
              autoComplete="username"
              value={dbUser}
              onChange={e => setDbUser(e.target.value)}
              disabled={connected}
              sx={fieldSx}
            />
            <TextField
              fullWidth
              margin="dense"
              label="Password"
              id="db-password"
              type="password"
              name="password"
              autoComplete="current-password"
              value={dbPassword}
              onChange={e => setDbPassword(e.target.value)}
              disabled={connected}
              sx={fieldSx}
            />
            <TextField
              fullWidth
              margin="dense"
              label="Server"
              id="db-server"
              name="server"
              autoComplete="off"
              value={dbHost}
              onChange={e => setDbHost(e.target.value)}
              disabled={connected}
              sx={fieldSx}
            />
            <TextField
              fullWidth
              margin="dense"
              label="Database name"
              id="db-name"
              name="database"
              autoComplete="off"
              value={dbName}
              onChange={e => setDbName(e.target.value)}
              disabled={connected}
              sx={fieldSx}
            />
              </>
            )}
          </>
        ) : (
          <TextField
            fullWidth
            margin="dense"
            label="Connection string"
            id="db-connection-string"
            name="connection-string"
            type={showConnectionString ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder={`postgresql://user:password@host:5432/database or mysql://user:password@host:3306/database${
              isDesktop() ? ' or sqlite:///path/to/file.db' : ''
            }`}
            value={connectionString}
            onChange={e => handleConnectionStringChange(e.target.value)}
            disabled={connected}
            helperText="Kept in sync with the Fields tab -- typing here fills the fields, and switching to this tab rebuilds the string from whatever's in them."
            slotProps={{
              input: {
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton
                      aria-label={
                        showConnectionString ? 'Hide connection string' : 'Show connection string'
                      }
                      onClick={() => setShowConnectionString(show => !show)}
                      edge="end"
                      size="small"
                      sx={{ color: 'var(--icon-color)' }}
                    >
                      {showConnectionString ? (
                        <VisibilityOff fontSize="small" />
                      ) : (
                        <Visibility fontSize="small" />
                      )}
                    </IconButton>
                  </InputAdornment>
                ),
              },
            }}
            sx={fieldSx}
          />
        )}
      </Box>

      <Box
        sx={{
          flexShrink: 0,
          mt: 2,
          display: 'flex',
          gap: 1.5,
          // Test and Save keep their width while they read "Testing..." or
          // "Saving...", so pressing one never moves the other.
          '& .MuiButton-root': { whiteSpace: 'nowrap' },
          '& .MuiButton-root[data-fixed-width]': { minWidth: 120 },
        }}
      >
        <Button
          type="button"
          variant="outlined"
          onClick={onDone}
          sx={{
            borderColor: 'var(--border-color)',
            color: 'var(--text-color)',
            '&:hover': {
              borderColor: 'var(--primary-color)',
              backgroundColor: 'var(--node-column-bg)',
            },
          }}
        >
          {connected ? 'Done' : 'Cancel'}
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button
          type="button"
          variant="outlined"
          data-fixed-width
          onClick={handleTest}
          disabled={!!connected || connecting || testing || (isSqlite && !dbName.trim())}
          sx={{
            borderColor: 'var(--primary-color)',
            color: 'var(--primary-color)',
            '&:hover': {
              borderColor: 'var(--primary-color)',
              backgroundColor: 'var(--node-column-bg)',
            },
          }}
        >
          {testing ? 'Testing...' : 'Test'}
        </Button>
        <Button
          type="submit"
          variant="contained"
          data-fixed-width
          disabled={!!connected || connecting || testing || (isSqlite && !dbName.trim())}
          sx={{
            backgroundColor: 'var(--primary-color)',
            color: 'var(--primary-text-color)',
            '&:hover': { backgroundColor: 'var(--primary-color-hover)' },
            '&:disabled': {
              backgroundColor: 'var(--icon-color)',
              color: 'var(--text-color)',
              opacity: 0.6,
            },
          }}
        >
          {connected ? 'Saved' : connecting ? 'Saving...' : 'Save'}
        </Button>
      </Box>
    </Box>
  );
};

/**
 * One saved connection: a collapsed row (switch active, recolor, rename,
 * and the robot that says whether agents can use it) plus, for desktop
 * only, an expandable panel: what AI agents may do on it, then refresh and
 * delete.
 *
 * This is the only place a database's agent access and data masking are
 * set (AgentAccessSettings). The Agent page holds connecting an agent and
 * the rule sets masking starts from, but no list of databases: one list
 * of databases in the app is easier to find than two.
 *
 * Browser mode has no agents, so it keeps the flat row (color, name,
 * refresh, delete) with nothing to expand.
 */
const ConnectionRow = observer(
  ({
    id,
    label,
    isActive,
    isLive,
    switchDisabled,
    onSwitch,
    focus,
  }: {
    id: string;
    label: string;
    isActive: boolean;
    isLive: boolean;
    switchDisabled: boolean;
    onSwitch: () => void;
    // Set when something asked to open this database's settings
    // (openAgentDatabase). `n` changes with every request, so asking again
    // opens it again.
    focus?: { n: number; ruleId?: string };
  }) => {
    const { global } = useStores();
    const desktop = isDesktop();
    const [expanded, setExpanded] = useState(false);
    const rowRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (!focus) return;
      setExpanded(true);
      rowRef.current?.scrollIntoView({ block: 'nearest' });
    }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
    const [confirmingRemove, setConfirmingRemove] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [reindexing, setReindexing] = useState(false);
    const [reindexed, setReindexed] = useState(false);
    // Independent of `expanded` -- renaming is its own affordance (the
    // pencil icon next to the name), not a side effect of opening the row's
    // advanced options (access policy/MCP/delete). Matches
    // AccessPolicySection's own dedicated rename pattern rather than the
    // two sections each inventing their own.
    const [renaming, setRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState(label);
    const [renameSaving, setRenameSaving] = useState(false);
    const [colorPickerAnchor, setColorPickerAnchor] = useState<HTMLElement | null>(null);
    const reindexedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Keeps the draft in sync with a rename committed elsewhere (there's no
    // other UI that renames a connection today, but this is what a future
    // one would need to not be silently overwritten on this row's next edit).
    useEffect(() => setRenameValue(label), [label]);

    useEffect(() => {
      return () => {
        if (reindexedTimeoutRef.current) clearTimeout(reindexedTimeoutRef.current);
      };
    }, []);

    const commitRename = async () => {
      const trimmed = renameValue.trim();
      if (!trimmed) {
        setRenameValue(label);
        setRenaming(false);
        return;
      }
      if (trimmed === label) {
        setRenaming(false);
        return;
      }
      setRenameSaving(true);
      try {
        await global.renameConnection(id, trimmed);
      } catch {
        // Failure is already surfaced via the global connection-error snackbar.
      } finally {
        setRenameSaving(false);
        setRenaming(false);
      }
    };

    const handleReindexClick = () => {
      if (reindexing) return;
      setReindexing(true);
      global
        .reindexConnection(id)
        .then(() => {
          setReindexed(true);
          reindexedTimeoutRef.current = setTimeout(() => setReindexed(false), 1500);
        })
        .catch(() => {
          // Failure is already surfaced via the global connection-error snackbar.
        })
        .finally(() => setReindexing(false));
    };

    // Deleting asks in a dialog, like every other choice that can't be undone.
    const handleRemoveClick = () => setConfirmingRemove(true);
    const deleteConnection = async () => {
      setRemoving(true);
      await global.deleteConnection(id).finally(() => setRemoving(false));
    };

    // What agents can do here, shown as the robot after the name. It is set
    // in this row's settings, which the robot opens.
    const connection = global.connections.find(c => c.id === id);
    const ownPolicy = global.connectionPolicy(id);
    const rulesOn = ownPolicy?.rules.filter(m => m.enabled).length ?? 0;
    const access = agentAccessOf(connection);
    const agentSummary =
      access === 'off'
        ? "AI agents can't use this database"
        : access === 'every-column'
          ? 'AI agents can use this database and read every column, unmasked'
          : `AI agents can use this database, with masking (${rulesOn} rule${rulesOn === 1 ? '' : 's'} on)`;
    const disabledWhileBusy = switchDisabled || removing;

    return (
      <Box
        ref={rowRef}
        sx={{
          minWidth: 0,
          borderBottom: '1px solid var(--border-color)',
          opacity: disabledWhileBusy ? 0.6 : 1,
        }}
      >
        <Box
          // On desktop a click opens the row's settings, and connecting is
          // its own Connect button: switching the tab's database is too big
          // a side effect for a click meant to look inside. The web build
          // has no settings to open, so a click there connects.
          onClick={() => !disabledWhileBusy && (desktop ? setExpanded(v => !v) : onSwitch())}
          tabIndex={disabledWhileBusy ? -1 : 0}
          role="button"
          aria-label={desktop ? `${label}: ${expanded ? 'hide' : 'show'} its settings` : `Switch to connection ${label}`}
          aria-expanded={desktop ? expanded : undefined}
          onKeyDown={e => {
            // A keydown on the rename TextField (a real descendant of this
            // row, not a separate stop) bubbles up to this handler same as
            // any other keydown -- without this check, Space while renaming
            // never reached the input (this role="button" Space/Enter
            // activation ran first, calling preventDefault) and switched to
            // this connection as a side effect on top of that (reported
            // directly as "can't add spaces" to a connection name).
            const target = e.target as HTMLElement;
            if (target.closest('input, textarea, [contenteditable="true"]')) return;
            if ((e.key === 'Enter' || e.key === ' ') && !disabledWhileBusy) {
              e.preventDefault();
              if (desktop) setExpanded(v => !v);
              else onSwitch();
            }
          }}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            minWidth: 0,
            px: 1.5,
            py: 1,
            borderLeft: isActive ? '2px solid var(--primary-color)' : '2px solid transparent',
            backgroundColor: isActive ? 'var(--node-column-bg)' : 'transparent',
            cursor: disabledWhileBusy ? 'default' : 'pointer',
            outline: 'none',
            '&:focus-visible': {
              outline: '2px solid var(--primary-color)',
              outlineOffset: '-2px',
            },
            '&:hover': { backgroundColor: 'var(--node-column-bg)' },
          }}
        >
          {/* The tab's connection: a zap in a slot every row keeps, so
              the names line up whether or not it's this one. */}
          {desktop && (
            <Box sx={{ width: 16, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
              {isActive && (
                <Tooltip title="This tab's connection">
                  <BoltIcon
                    aria-label="This tab's connection"
                    sx={{ fontSize: 16, color: 'var(--primary-color)' }}
                  />
                </Tooltip>
              )}
            </Box>
          )}
          <Box
            title={isLive ? 'Click to change color' : 'Not connected yet -- click to change color'}
            onClick={e => {
              e.stopPropagation();
              setColorPickerAnchor(e.currentTarget);
            }}
            sx={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              flexShrink: 0,
              boxSizing: 'border-box',
              cursor: 'pointer',
              backgroundColor: isLive
                ? global.getConnectionColor(id) || 'var(--border-color)'
                : 'transparent',
              border: isLive
                ? 'none'
                : `1.5px solid ${global.getConnectionColor(id) || 'var(--border-color)'}`,
              transition: 'opacity 0.15s',
              '&:hover': { opacity: 0.7 },
            }}
          />
          {colorPickerAnchor && (
            <Popover
              open
              anchorEl={colorPickerAnchor}
              onClose={() => setColorPickerAnchor(null)}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
              transformOrigin={{ vertical: 'top', horizontal: 'left' }}
              slotProps={{
                paper: {
                  onClick: (e: MouseEvent) => e.stopPropagation(),
                  sx: {
                    backgroundColor: 'var(--background-color)',
                    backgroundImage: 'none',
                    border: '1px solid var(--border-color)',
                    borderRadius: 1,
                    p: 0.75,
                    display: 'flex',
                    gap: 0.75,
                  },
                },
              }}
            >
              {CONNECTION_COLOR_PALETTE.map(color => (
                <Box
                  key={color}
                  onClick={() => {
                    global.setConnectionColor(id, color);
                    setColorPickerAnchor(null);
                  }}
                  sx={{
                    width: 18,
                    height: 18,
                    borderRadius: '50%',
                    backgroundColor: color,
                    cursor: 'pointer',
                    border:
                      color === global.getConnectionColor(id)
                        ? '2px solid var(--text-color)'
                        : '2px solid transparent',
                    transition: 'transform 0.1s',
                    '&:hover': { transform: 'scale(1.25)' },
                  }}
                />
              ))}
            </Popover>
          )}
          {/* Name (or its rename field) and Connect share this flexible
              region. Everything after it (the robot, the pencil, the
              chevron) is on every row, so those icons line up in the same
              columns on every row. The name truncates to make room. */}
          <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 1 }}>
            {desktop && renaming ? (
              <TextField
                autoFocus
                variant="standard"
                size="small"
                value={renameValue}
                disabled={renameSaving}
                onClick={e => e.stopPropagation()}
                onFocus={e => e.target.select()}
                onChange={e => setRenameValue(e.target.value)}
                onBlur={commitRename}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    (e.target as HTMLInputElement).blur();
                  } else if (e.key === 'Escape') {
                    setRenameValue(label);
                    setRenaming(false);
                  }
                }}
                sx={{
                  flex: 1,
                  minWidth: 0,
                  // A long saved hostname (e.g. a full connection string) must
                  // not push this field wider than the row -- MUI nests a
                  // couple of flex layers between the TextField root and the
                  // actual <input>, and each one needs its own min-width: 0
                  // or the outermost one alone doesn't let the real overflow
                  // culprit (the input's own intrinsic content width) shrink.
                  '& .MuiInputBase-root': { minWidth: 0 },
                  '& .MuiInput-input': {
                    minWidth: 0,
                    py: 0,
                    fontFamily: 'var(--canvas-font)',
                    // Fixed px, not rem -- see SettingsPanelContent.tsx's
                    // settingsTheme comment.
                    fontSize: '14px',
                    color: 'var(--text-color)',
                  },
                  '& .MuiInput-underline:before': { borderBottomColor: 'var(--border-color)' },
                }}
              />
            ) : (
              <Typography
                component="span"
                variant="body2"
                title={isActive ? 'Active connection' : label}
                sx={{
                  // A fixed share of the row, so Connect after it forms a
                  // column; a longer name truncates. It may shrink below
                  // that share when the panel is narrow, so the row never
                  // overflows into the icons on the right.
                  flex: '0 1 55%',
                  minWidth: 0,
                  fontFamily: 'var(--canvas-font)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </Typography>
            )}
            {/* Connect in a column after the name: what you can do with this
                connection, then a spacer, then its other actions at the far
                right, which line up on every row. The tab's own connection
                has its zap instead. */}
            {desktop && !isActive && !renaming && (
              <Button
                size="small"
                disabled={disabledWhileBusy}
                onClick={e => {
                  e.stopPropagation();
                  onSwitch();
                }}
                onKeyDown={e => e.stopPropagation()}
                aria-label={`Connect to ${label}`}
                sx={{ ...actionSx, minWidth: 0, py: 0, flexShrink: 0 }}
              >
                Connect
              </Button>
            )}
          </Box>
          {/* What agents can do here: the sidebar's robot, on every row.
              Faint and hollow when agents can't use it, solid when they
              can, in the warning colour when nothing is masked. It opens
              this row's settings, where that is set. It is on every row,
              so it sits with the fixed icons on the right and never
              crowds the name or the pencil. */}
          {desktop && (
            <Tooltip title={`${agentSummary}. Click to change.`}>
              <IconButton
                size="small"
                onClick={e => {
                  e.stopPropagation();
                  setExpanded(true);
                }}
                onKeyDown={e => e.stopPropagation()}
                aria-label={`${label}: ${agentSummary}. Open its settings.`}
                sx={{ p: 0.25, flexShrink: 0 }}
              >
                {access === 'off' ? (
                  <SmartToyOutlined sx={{ fontSize: 16, color: 'var(--icon-color)', opacity: 0.35 }} />
                ) : (
                  <SmartToy
                    sx={{
                      fontSize: 16,
                      color: access === 'every-column' ? 'var(--text-warning-color)' : 'var(--primary-color)',
                    }}
                  />
                )}
              </IconButton>
            </Tooltip>
          )}
          {desktop && (
            // Always mounted (hidden via visibility, not conditionally
            // unmounted) while renaming -- unmounting it freed up its own
            // width, which the flex:1 name/chip wrapper next to it
            // absorbed, dragging the agent icon sideways with it the same
            // way the chip itself used to drag the pencil (reported
            // directly). Reserving its space keeps that wrapper's
            // available width constant across every state.
            <EditIcon
              onClick={e => {
                e.stopPropagation();
                setRenameValue(label);
                setRenaming(true);
              }}
              titleAccess="Rename connection"
              sx={{
                fontSize: 14,
                cursor: 'pointer',
                opacity: 0.35,
                flexShrink: 0,
                visibility: renaming ? 'hidden' : 'visible',
                '&:hover': { opacity: 0.9 },
              }}
            />
          )}
          {desktop ? (
            <IconButton
              size="small"
              onClick={e => {
                e.stopPropagation();
                setExpanded(v => !v);
              }}
              aria-label={expanded ? 'Hide connection settings' : 'Show connection settings'}
              aria-expanded={expanded}
              sx={{
                p: 0.25,
                color: 'var(--icon-color)',
                transform: expanded ? 'rotate(180deg)' : 'none',
                transition: 'transform 0.15s',
              }}
            >
              <ExpandMoreIcon sx={{ fontSize: 18 }} />
            </IconButton>
          ) : (
            <>
              {/* Fixed-width slot, always rendered (even for a not-yet-live
                  connection, where it's simply empty) -- so the delete icon
                  after it lands in the same column on every row instead of
                  shifting over depending on whether this one has a refresh
                  icon to show. */}
              <Box sx={{ width: 16, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
                {isLive &&
                  (reindexed ? (
                    <CheckIcon sx={{ fontSize: 16, color: 'var(--icon-color-highlight)' }} />
                  ) : (
                    <RefreshIcon
                      onClick={e => {
                        e.stopPropagation();
                        handleReindexClick();
                      }}
                      titleAccess="Refresh schema — pick up tables or columns added since this connection last loaded them"
                      sx={{
                        fontSize: 16,
                        cursor: reindexing ? 'default' : 'pointer',
                        opacity: reindexing ? 0.7 : 0.35,
                        '&:hover': { opacity: reindexing ? undefined : 0.9 },
                        '@keyframes pine-reindex-spin': {
                          from: { transform: 'rotate(0deg)' },
                          to: { transform: 'rotate(360deg)' },
                        },
                        animation: reindexing ? 'pine-reindex-spin 0.8s linear infinite' : 'none',
                      }}
                    />
                  ))}
              </Box>
              {!isPlayground() && (
                <DeleteOutlineIcon
                  onClick={e => {
                    e.stopPropagation();
                    handleRemoveClick();
                  }}
                  titleAccess="Delete connection"
                  sx={{
                    fontSize: 16,
                    cursor: 'pointer',
                    opacity: confirmingRemove ? 1 : 0.35,
                    color: confirmingRemove ? 'var(--text-warning-color)' : 'inherit',
                    '&:hover': { opacity: 0.9 },
                  }}
                />
              )}
            </>
          )}
        </Box>

        {desktop && expanded && (
          <Box
            sx={{
              minWidth: 0,
              boxSizing: 'border-box',
              width: '100%',
              px: 1.5,
              pt: 1,
              pb: 2,
              pl: 3.5,
              display: 'flex',
              flexDirection: 'column',
              gap: 1.5,
            }}
          >
            <ConfirmDialog
              open={confirmingRemove}
              title={`Delete ${label}?`}
              confirmLabel="Delete connection"
              danger
              onConfirm={deleteConnection}
              onClose={() => setConfirmingRemove(false)}
            >
              <p>Its saved details and its data masking are deleted. This can&apos;t be undone.</p>
            </ConfirmDialog>

            {connection && <AgentAccessSettings connection={connection} focusedRuleId={focus?.ruleId} />}

            {/* The row's other actions. Delete opens a dialog, hence the
                ellipsis; its red lives there, next to the consequence. */}
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5, ml: -0.75 }}>
              <Button
                size="small"
                disabled={!isLive || reindexing}
                onClick={handleReindexClick}
                title="Pick up tables or columns added since this connection last loaded them"
                startIcon={
                  reindexed ? (
                    <CheckIcon sx={actionIconSx} />
                  ) : (
                    <RefreshIcon
                      sx={{
                        ...actionIconSx,
                        '@keyframes pine-reindex-spin': { from: { transform: 'rotate(0deg)' }, to: { transform: 'rotate(360deg)' } },
                        animation: reindexing ? 'pine-reindex-spin 0.8s linear infinite' : 'none',
                      }}
                    />
                  )
                }
                sx={actionSx}
              >
                {reindexing ? 'Refreshing…' : reindexed ? 'Schema refreshed' : 'Refresh schema'}
              </Button>
              {!isPlayground() && (
                <Button
                  size="small"
                  onClick={handleRemoveClick}
                  startIcon={<DeleteOutlineIcon sx={actionIconSx} />}
                  sx={actionSx}
                >
                  Delete connection…
                </Button>
              )}
            </Box>
          </Box>
        )}
      </Box>
    );
  },
);

/**
 * The Connections settings section: a list of saved connections (switch
 * active, rename, recolor, delete) plus an "add
 * connection" sub-view. Absorbs what used to be pages/settings.tsx (the add
 * form) and the connection-management half of ActiveConnection.tsx's
 * dropdown menu -- that dropdown is now just a quick switcher, see
 * ActiveConnection.tsx.
 */
const ConnectionsSection = () => {
  const { global } = useStores();
  // The add form, when it's open. `key` remounts the form for every new
  // request, so a second request, or a new reconnect hint, starts it fresh.
  const [form, setForm] = useState<{ key: number; hint: ReconnectHint | null } | null>(null);
  const openForm = (hint: ReconnectHint | null) =>
    setForm(prev => ({ key: (prev?.key ?? 0) + 1, hint }));

  // "New Database Connection" and a saved password that won't unlock both
  // ask for the form through the store. This section is usually mounted
  // already when they do: Settings prewarms it while the app is idle and
  // keeps it mounted after closing (see SettingsDock.tsx). Reading the
  // request only on mount lost it, and the list showed instead. So watch
  // for it, every time.
  const addRequested = global.settingsConnectionsAdding || !!global.reconnectHint;
  useEffect(() => {
    if (!addRequested) return;
    const hint = global.consumeReconnectHint();
    global.consumeSettingsConnectionsAdding();
    setForm(prev => ({ key: (prev?.key ?? 0) + 1, hint }));
  }, [addRequested, global]);
  const [switchingConnection, setSwitchingConnection] = useState(false);

  // A request to open one database's settings (openAgentDatabase), from
  // the results grid or the Agent page. Watched like the add form's, since
  // this section stays mounted. It closes the add form if that is open.
  const [focus, setFocus] = useState<{ n: number; connectionId: string; ruleId?: string } | null>(null);
  const focusRequested = global.agentDatabaseFocus;
  useEffect(() => {
    if (!focusRequested) return;
    setForm(null);
    setFocus(prev => ({ n: (prev?.n ?? 0) + 1, ...focusRequested }));
    global.clearAgentDatabaseFocus();
  }, [focusRequested, global]);

  const activeSession = global.sessions[global.activeSessionId];

  const handleSwitchTo = async (id: string) => {
    // Already this tab's, and open. Picking it while it isn't open
    // reconnects it.
    if (id === global.activeConnectionId && global.isConnectionLive(id)) return;
    if (isDesktop()) {
      if (activeSession?.expression.trim()) {
        global.requestConnectionSwitch({ kind: 'connectToSavedProfile', id });
        return;
      }
      setSwitchingConnection(true);
      try {
        await global.connectToSavedProfile(id);
      } catch {
        // A DecryptionFailedError sets global.reconnectHint, which opens the
        // add form through the effect above. Other failures are reported
        // through global.connectionError.
      } finally {
        setSwitchingConnection(false);
      }
      return;
    }
    setSwitchingConnection(true);
    try {
      await global.selectConnection(id);
    } catch (e) {
      // selectConnection has already shown why; this only stops the
      // rejection from going unhandled.
      console.error('[connections] switching failed ->', e);
    } finally {
      setSwitchingConnection(false);
    }
  };

  const headerSx = {
    flexShrink: 0,
    color: 'var(--text-color)',
    pb: 1.5,
    mb: 2,
    borderBottom: '1px solid var(--border-color)',
  };

  if (form) {
    return (
      <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <Typography variant="h6" component="h2" sx={headerSx}>
          Add connection
        </Typography>
        {/* AddConnectionForm manages its own internal scroll (fields) vs.
            fixed footer (Cancel, Test, Save) split -- this just sizes the space
            it fills, it must not scroll itself or the footer would scroll
            away again. */}
        <Box sx={{ flex: 1, minHeight: 0 }}>
          <AddConnectionForm key={form.key} reconnectHint={form.hint} onDone={() => setForm(null)} />
        </Box>
      </Box>
    );
  }

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
      {/* The section's main action sits beside its title, always in view,
          however long the list below gets. */}
      {/* Right padding keeps Add connection clear of the panel's own close
          button in its top-right corner (SettingsPanelContent). */}
      <Box sx={{ ...headerSx, display: 'flex', alignItems: 'center', gap: 1, pr: 5 }}>
        <Typography variant="h6" component="h2" sx={{ flex: 1, minWidth: 0, color: 'var(--text-color)' }}>
          Database Connections
        </Typography>
        {global.connections.length > 0 && (
          <Button
            size="small"
            variant="outlined"
            onClick={() => openForm(null)}
            startIcon={<AddIcon sx={actionIconSx} />}
            sx={{ ...actionSx, px: 1.25, flexShrink: 0, borderColor: 'var(--primary-color)' }}
          >
            Add connection
          </Button>
        )}
      </Box>

      {/* Rows carry no border of their own -- a bottom hairline between
          rows (same convention as PreferencesSection's ToggleRow) instead
          of each one boxed like a card. The active connection is marked by
          tinting the whole row, the same left-accent-plus-background
          treatment the settings rail itself uses for its active section.
          Only this row list scrolls -- the title and Add connection above
          stay put. */}
      <Box className="styled-scrollbar" sx={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto' }}>
        {/* An empty list is where the first connection gets added. */}
        {global.connections.length === 0 && (
          <Box sx={{ py: 4, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1.5 }}>
            <Typography variant="body2" sx={{ color: 'var(--text-color)' }}>
              No connections yet. Add a database to start querying it.
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                size="small"
                onClick={() => openForm(null)}
                sx={{ textTransform: 'none', bgcolor: 'var(--primary-color)', color: '#fff', '&:hover': { bgcolor: 'var(--primary-color)', opacity: 0.9 } }}
              >
                Add connection
              </Button>
              {isDesktop() && <SampleDatabaseButton />}
            </Box>
          </Box>
        )}
        {global.connections.map(
          ({ id, label }) => {
            const isActive = id === activeSession?.connectionId;
            const isLive = global.isConnectionLive(id);
            return (
              <ConnectionRow
                key={id}
                id={id}
                label={label}
                focus={focus?.connectionId === id ? focus : undefined}
                isActive={isActive}
                isLive={isLive}
                switchDisabled={switchingConnection}
                onSwitch={() => handleSwitchTo(id)}
              />
            );
          },
        )}
      </Box>

    </Box>
  );
};

export default observer(ConnectionsSection);
