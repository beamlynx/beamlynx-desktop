import React from 'react';
import { Badge, Box, ButtonBase, Divider, Tooltip, Typography } from '@mui/material';
import {
  KeyboardDoubleArrowLeft,
  KeyboardDoubleArrowRight,
  Notifications,
  SmartToyOutlined,
  ChatBubbleOutline,
  PaletteOutlined,
  TuneOutlined,
  HubOutlined,
  InfoOutlined,
  AccountCircleOutlined,
  LibraryBooksOutlined,
} from '@mui/icons-material';
import type { SvgIconComponent } from '@mui/icons-material';
import type { SettingsSection } from '../store/global.store';
import { observer } from 'mobx-react-lite';
import { useStores } from '../store/store-container';
import { isDesktop } from '../store/util';
import { getKeybindingDisplayForCommand } from '../utils/keybindings';
import type { Investigation } from '../store/investigations';
import { DESKTOP_ONLY_SECTIONS, RAIL_ITEMS } from './settings/settings-sections';
import ActiveConnection from './ActiveConnection';
import DatabaseOutlined from './icons/DatabaseOutlined';
import useAccountStatus from '../hooks/useAccountStatus';

/**
 * The sidebar on the left, like Slack's: icons only by default, with labels
 * and the agent's investigations once expanded. Settings' sections are
 * items of their own, each with its icon: one opens Settings at that
 * section, beside the sidebar. One column of navigation, with no Settings
 * heading in between. It holds what used to sit in
 * the header's right corner -- the agent, what's new, and settings -- so they
 * open on the same side as what they show: the settings panel and an
 * investigation's timeline both open on the left.
 *
 * The agent's robot sits at the bottom, from the agent's first
 * investigation on. It pulses while the agent works and carries a count of
 * the decisions it is waiting on. Clicking it opens what most needs you, or else
 * the current investigation (GlobalStore.focusAgentTab). Expanded, each
 * investigation is listed by its question.
 *
 * You are at the bottom-left, as in Slack or VS Code: the Account item shows
 * your initials once signed in, and a dot until then. The top is for the
 * connection, which is what you work in.
 */

// Each settings section's icon: the item's only mark when collapsed.
const SECTION_ICONS: Record<SettingsSection, SvgIconComponent> = {
  connections: DatabaseOutlined,
  theme: PaletteOutlined,
  preferences: TuneOutlined,
  mcp: HubOutlined,
  account: AccountCircleOutlined,
  about: InfoOutlined,
};

const COLLAPSED = 48;
const EXPANDED = 232;

// The pulse while the agent works: the robot breathes rather than spins, so
// it reads as "busy" without pulling the eye the way a spinner does.
const pulse = {
  animation: 'pine-agent-pulse 1.4s ease-in-out infinite',
  '@keyframes pine-agent-pulse': {
    '0%, 100%': { opacity: 1 },
    '50%': { opacity: 0.35 },
  },
};

type RailItemProps = {
  icon: React.ReactNode;
  label: string;
  expanded: boolean;
  active?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  tooltip?: string;
};

const RailItem = ({ icon, label, expanded, active, onClick, ariaLabel, tooltip }: RailItemProps) => {
  const button = (
    <ButtonBase
      onClick={onClick}
      aria-label={ariaLabel ?? label}
      sx={{
        width: '100%',
        height: 36,
        justifyContent: expanded ? 'flex-start' : 'center',
        gap: 1.25,
        px: expanded ? 1.25 : 0,
        borderRadius: 1,
        color: active ? 'var(--text-color)' : 'var(--canvas-text-dim)',
        backgroundColor: active ? 'var(--node-column-bg)' : 'transparent',
        '&:hover': { backgroundColor: 'var(--node-column-bg)', color: 'var(--text-color)' },
      }}
    >
      <Box sx={{ display: 'flex', flexShrink: 0 }}>{icon}</Box>
      {expanded && (
        <Typography noWrap sx={{ fontSize: 13, fontFamily: 'var(--canvas-font)' }}>
          {label}
        </Typography>
      )}
    </ButtonBase>
  );
  // Collapsed, the label is only a tooltip away.
  return expanded ? button : (
    <Tooltip title={tooltip ?? label} placement="right">
      {button}
    </Tooltip>
  );
};

const InvestigationItem = observer(({ investigation }: { investigation: Investigation }) => {
  const { global } = useStores();
  const active = global.activeSessionId === investigation.sessionId;
  const waiting = investigation.pendingDecisions.length;
  return (
    <ButtonBase
      onClick={() => global.openInvestigationTab(investigation)}
      sx={{
        width: '100%',
        justifyContent: 'flex-start',
        gap: 1,
        pl: 4.5,
        pr: 1.25,
        py: 0.5,
        borderRadius: 1,
        color: active ? 'var(--text-color)' : 'var(--canvas-text-dim)',
        backgroundColor: active ? 'var(--node-column-bg)' : 'transparent',
        '&:hover': { backgroundColor: 'var(--node-column-bg)', color: 'var(--text-color)' },
      }}
    >
      <Typography noWrap sx={{ flex: 1, minWidth: 0, textAlign: 'left', fontSize: 13 }}>
        {investigation.question ?? 'Agent investigation'}
      </Typography>
      {waiting > 0 && (
        <Box
          sx={{
            flexShrink: 0,
            minWidth: 16,
            height: 16,
            px: 0.5,
            borderRadius: 8,
            fontSize: 10,
            fontWeight: 600,
            lineHeight: '16px',
            textAlign: 'center',
            backgroundColor: 'var(--notification-color)',
            color: 'var(--background-color)',
          }}
          aria-label={`${waiting} waiting for your answer`}
        >
          {waiting}
        </Box>
      )}
    </ButtonBase>
  );
});

// Up to two letters for the signed-in person: from the name, or else the email.
const initials = (name: string | null, email: string | null) => {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (email ?? '?').slice(0, 1).toUpperCase();
};

const SideRail = observer(({ hasUnreadUpdates, onOpenChangelog }: { hasUnreadUpdates: boolean; onOpenChangelog: () => void }) => {
  const { global } = useStores();
  const account = useAccountStatus();
  const expanded = global.sideRailExpanded;
  const activity = global.agentActivity;
  const waiting = global.agentDecisionsWaiting;
  const working = activity.working;
  const agentHighlight = waiting > 0 || global.mcpHasUnseenActivity;
  const onAgentTab = global.agentSessionIds.includes(global.activeSessionId);
  const agentStatus = working
    ? `Agent: ${activity.current?.summary ?? 'working'}`
    : waiting > 0
      ? `Agent: waiting for your answer`
      : global.investigations.length > 0
        ? 'Open the agent’s investigation'
        : 'Agent: connect one to Beamlynx';
  // One item for agents: with no investigation yet it opens the setup, and
  // after that the agent's work, which links to the setup again.
  const setupOpen = global.showSettings && global.settingsSection === 'mcp';
  // A lone investigation the agent hasn't named yet would only repeat
  // "Agent", which already opens it, so it isn't listed.
  const listInvestigations = !(global.investigations.length === 1 && !global.investigations[0].question);
  const openAgents = () => {
    if (global.investigations.length > 0) global.focusAgentTab();
    else global.setShowSettings(!setupOpen, setupOpen ? undefined : 'mcp');
  };

  return (
    <Box
      component="nav"
      aria-label="Sidebar"
      sx={{
        width: expanded ? EXPANDED : COLLAPSED,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 0.5,
        pt: 1,
        pb: 0.5,
        px: 0.5,
        mr: 1,
        borderRight: '1px solid var(--border-color)',
        transition: 'width var(--motion-fast) var(--motion-ease-enter)',
        overflow: 'hidden',
      }}
    >
      {/* The active tab's database connection, at the top like a
          workspace in Slack: click it to switch. */}
      <ActiveConnection expanded={expanded} />
      <Divider sx={{ my: 0.5, borderColor: 'var(--border-color)' }} />

      {/* Settings' sections, each an item of its own: one opens Settings at
          that section, and the open one closes it again. */}
      {/* Account isn't a setting of the app: it's at the bottom. */}
      {/* Library (saved recipes) sits second, after Database Connections:
          it opens in the same docked slot, and the two replace each other.
          Desktop only: recipes are stored by the desktop app. */}
      {RAIL_ITEMS.filter(item => item.id !== 'account').map((item, index) => {
        const open = global.showSettings && item.id === global.settingsSection;
        const desktopOnly = DESKTOP_ONLY_SECTIONS.includes(item.id) && !isDesktop();
        const Icon = SECTION_ICONS[item.id];
        return (
          <React.Fragment key={item.id}>
            <RailItem
              icon={<Icon sx={{ fontSize: 20, opacity: desktopOnly ? 0.55 : 1 }} />}
              label={desktopOnly ? `${item.label} (desktop)` : item.label}
              ariaLabel={open ? `Close ${item.label}` : item.label}
              tooltip={desktopOnly ? `${item.label} (desktop app only)` : item.label}
              expanded={expanded}
              active={open}
              onClick={() => (open ? global.setShowSettings(false) : global.setShowSettings(true, item.id))}
            />
            {index === 0 && isDesktop() && (
              <RailItem
                icon={<LibraryBooksOutlined sx={{ fontSize: 20 }} />}
                label="Library"
                ariaLabel={global.showLibrary ? 'Close Library' : 'Library'}
                // Ctrl+O, shown where the Library is opened rather than inside it.
                tooltip={`Library: your saved recipes${
                  getKeybindingDisplayForCommand('use-recipe') ? ` (${getKeybindingDisplayForCommand('use-recipe')})` : ''
                }`}
                expanded={expanded}
                active={global.showLibrary}
                onClick={() => global.setShowLibrary(!global.showLibrary)}
              />
            )}
          </React.Fragment>
        );
      })}

      <Box sx={{ flex: 1 }} />

      {/* The agent, at the bottom: before any investigation it opens the
          setup for connecting one, and afterwards the agent's work. */}
      {isDesktop() && (
        <>
          <RailItem
            icon={
              <Badge
                badgeContent={waiting}
                sx={{
                  // The badge's text in the background colour inverts cleanly
                  // against each theme's notification amber.
                  '& .MuiBadge-badge': {
                    backgroundColor: 'var(--notification-color)',
                    color: 'var(--background-color)',
                    fontSize: '0.625rem',
                    fontWeight: 600,
                    height: 16,
                    minWidth: 16,
                  },
                }}
              >
                <SmartToyOutlined
                  sx={{
                    fontSize: 20,
                    color: working
                      ? 'var(--canvas-trace)'
                      : agentHighlight
                        ? 'var(--notification-color)'
                        : 'inherit',
                    ...(working ? pulse : {}),
                  }}
                />
              </Badge>
            }
            label="Agent"
            ariaLabel={waiting > 0 ? `Agent (${waiting} waiting for your answer)` : 'Agent'}
            tooltip={agentStatus}
            expanded={expanded}
            active={(onAgentTab && (!expanded || !listInvestigations)) || setupOpen}
            onClick={openAgents}
          />
          {expanded &&
            listInvestigations &&
            global.investigations.map(investigation => (
              <InvestigationItem key={investigation.id} investigation={investigation} />
            ))}
          {/* A new conversation with the agent built into the app. Without
              an API key it opens the Agent page, where the key goes. */}
          {/* Shown once the desktop app has said whether a key is set
              (McpBridge.tsx): null in the prerendered page, on the web, and
              with a desktop app older than the built-in agent. */}
          {global.builtInAgentKey !== null && (
            <RailItem
              icon={<ChatBubbleOutline sx={{ fontSize: 19 }} />}
              label="Ask about your data"
              tooltip={
                global.builtInAgentKey?.set
                  ? 'Ask about your data: a new conversation with the built-in agent'
                  : 'Ask about your data: add your Anthropic API key first'
              }
              expanded={expanded}
              onClick={() => global.startBuiltInAgent()}
            />
          )}
        </>
      )}


      <RailItem
        icon={
          <Notifications
            sx={{ fontSize: 20, color: hasUnreadUpdates ? 'var(--notification-color)' : 'inherit' }}
          />
        }
        label="What’s new"
        ariaLabel={hasUnreadUpdates ? "What's new (unread updates)" : "What's new"}
        expanded={expanded}
        onClick={onOpenChangelog}
      />
      {/* You: your initials once signed in, a dot until then. Desktop only,
          like sign-in itself. Shown even when this build has no sign-in (every
          dev build) or the desktop app is too old for it: Settings -> Account
          then says why, and the sidebar looks the same in every build. */}
      {isDesktop() && (() => {
        const open = global.showSettings && global.settingsSection === 'account';
        const canSignIn = account?.available === true;
        const user = account?.user ?? null;
        const label = user ? user.name ?? user.email ?? 'Account' : canSignIn ? 'Sign in' : 'Account';
        return (
          <RailItem
            icon={
              user ? (
                <Box
                  sx={{
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 9,
                    fontWeight: 600,
                    backgroundColor: 'var(--primary-color)',
                    color: '#fff',
                  }}
                >
                  {initials(user.name, user.email)}
                </Box>
              ) : (
                <Badge
                  variant="dot"
                  invisible={!canSignIn}
                  sx={{ '& .MuiBadge-badge': { backgroundColor: 'var(--notification-color)' } }}
                >
                  <AccountCircleOutlined sx={{ fontSize: 20 }} />
                </Badge>
              )
            }
            label={label}
            ariaLabel={open ? 'Close Account' : user ? `Account: ${label}` : 'Account: not signed in'}
            tooltip={user ? `Signed in as ${label}` : canSignIn ? 'Sign in' : 'Sign-in isn’t available in this build'}
            expanded={expanded}
            active={open}
            onClick={() => (open ? global.setShowSettings(false) : global.setShowSettings(true, 'account'))}
          />
        );
      })()}
      {/* Collapse or expand: a double chevron pointing the way the sidebar
          will move, unlike any other icon here. The menu icon it replaces
          looked like Database Connections' storage icon at this size. At the
          bottom, out of the way: the top is for the connection. */}
      <RailItem
        icon={
          expanded ? (
            <KeyboardDoubleArrowLeft sx={{ fontSize: 20 }} />
          ) : (
            <KeyboardDoubleArrowRight sx={{ fontSize: 20 }} />
          )
        }
        label="Collapse sidebar"
        ariaLabel={expanded ? 'Collapse the sidebar' : 'Expand the sidebar'}
        tooltip="Expand sidebar"
        expanded={expanded}
        onClick={() => global.setSideRailExpanded(!expanded)}
      />

    </Box>
  );
});

export default SideRail;
