import { Box, Tooltip } from '@mui/material';
import { useDesktopUpdateStatus } from '../hooks/useDesktopUpdateStatus';

// The one place the header shows an update. It appears only while there is
// one:
// - the update is downloading: UPDATING 42%, a quiet outline like DevModeChip.
//   It is news, not a call to act, so it isn't a button and isn't amber;
// - the update has downloaded: RESTART TO UPDATE restarts the app;
// - the app can't update itself: UPDATE TO X opens the download page.
// A version below the minimum gets RequiredUpdateScreen instead. The last
// two are filled amber, and buttons. Amber (--notification-color) is the
// app's "something is waiting for you" color, as on the agent's badge; the
// primary color it used to have is the active pane's accent, so the chip
// blended in. The text is near-black because white on the light themes'
// amber is too faint to read (~3.3:1; this is 4.8:1 or better). A dev build
// never updates itself, so this and DevModeChip don't show side by side.
const chipShape = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 0.75,
  height: 22,
  px: 1,
  borderRadius: 999,
  fontFamily: 'var(--code-font)',
  fontSize: '0.7rem',
  fontWeight: 700,
  letterSpacing: '0.08em',
  lineHeight: 1,
  userSelect: 'none',
} as const;

const Dot = () => (
  <Box component="span" sx={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: 'currentColor' }} />
);

const UpdateChip = () => {
  const status = useDesktopUpdateStatus();
  if (!status || status.state === 'none' || status.required) {
    return null;
  }
  if (status.state === 'downloading') {
    return (
      <Tooltip title={`Downloading Beamlynx ${status.version}. It installs when you restart.`}>
        <Box
          component="span"
          data-testid="update-chip-downloading"
          sx={{
            ...chipShape,
            border: '1px solid var(--border-color)',
            color: 'var(--icon-color)',
            cursor: 'default',
            // The number changes width as it counts: fixed-width digits keep the chip still.
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <Dot />
          UPDATING {status.percent}%
        </Box>
      </Tooltip>
    );
  }
  const desktop = typeof window !== 'undefined' ? window.beamlynxDesktop : undefined;
  const chip =
    status.state === 'downloaded'
      ? {
          label: 'RESTART TO UPDATE',
          tooltip: `Beamlynx ${status.version} is ready. Restart to finish updating.`,
          onClick: () => desktop?.restartToUpdate(),
        }
      : {
          label: `UPDATE TO ${status.version}`,
          tooltip: `This copy can't update itself. Download Beamlynx ${status.version} and install it over this one.`,
          onClick: () => desktop?.openDownloadPage(),
        };
  return (
    <Tooltip title={chip.tooltip}>
      <Box
        component="button"
        type="button"
        onClick={chip.onClick}
        sx={{
          ...chipShape,
          border: 'none',
          backgroundColor: 'var(--notification-color)',
          color: '#1a1b26',
          boxShadow: '0 0 0 3px color-mix(in srgb, var(--notification-color) 22%, transparent)',
          cursor: 'pointer',
          '&:hover': { opacity: 0.9 },
        }}
      >
        <Dot />
        {chip.label}
      </Box>
    </Tooltip>
  );
};

export default UpdateChip;
