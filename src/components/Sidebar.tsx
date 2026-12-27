"use no memo";
import { AppShellSection, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import {
  type Icon,
  IconChess,
  IconCpu,
  IconDatabase,
  IconFiles,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconSettings,
  IconSearch,
  IconUser,
} from "@tabler/icons-react";
import { Link, useMatchRoute } from "@tanstack/react-router";
import cx from "clsx";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { LichessWatchModal } from "./watch/LichessWatchModal";
import { isMobile } from "@/utils/platform";
import classes from "./Sidebar.module.css";

interface NavbarLinkProps {
  icon: Icon;
  label: string;
  url: string;
  expanded: boolean;
  onNavigate?: () => void;
}

function NavbarLink({ url, icon: Icon, label, expanded, onNavigate }: NavbarLinkProps) {
  const match = useMatchRoute();
  const linkEl = (
    <Link
      to={url}
      onClick={onNavigate}
      className={cx(classes.link, {
        [classes.linkExpanded]: expanded,
        [classes.active]: match({ to: url, fuzzy: true }) !== false,
      })}
    >
      <Icon size="1.35rem" stroke={1.6} style={{ flexShrink: 0 }} />
      {expanded && (
        <Text size="sm" fw={500} truncate className={classes.label}>
          {label}
        </Text>
      )}
    </Link>
  );

  if (expanded || isMobile()) {
    return linkEl;
  }

  return (
    <Tooltip label={label} position="right">
      {linkEl}
    </Tooltip>
  );
}

const linksdata = [
  { icon: IconChess, label: "Board", url: "/" },
  { icon: IconUser, label: "User", url: "/accounts" },
  { icon: IconFiles, label: "Files", url: "/files" },
  {
    icon: IconDatabase,
    label: "Databases",
    url: "/databases",
  },
  { icon: IconCpu, label: "Engines", url: "/engines" },
];

export function SideBar({
  expanded = false,
  onToggleExpand,
}: {
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const { t } = useTranslation();
  const mobile = isMobile();
  const [watchOpen, setWatchOpen] = useState(false);

  const handleNavigate = () => {
    if (mobile && expanded && onToggleExpand) {
      onToggleExpand();
    }
  };

  const links = linksdata.map((link) => (
    <NavbarLink
      {...link}
      label={t(`SideBar.${link.label}`)}
      key={link.label}
      expanded={expanded}
      onNavigate={handleNavigate}
    />
  ));

  return (
    <>
      {onToggleExpand && (
        <AppShellSection>
          <Tooltip label={expanded ? "Collapse" : "Expand"} position="right" disabled={expanded}>
            <UnstyledButton
              onClick={onToggleExpand}
              className={cx(classes.link, { [classes.linkExpanded]: expanded })}
              aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
            >
              {expanded ? (
                <IconLayoutSidebarLeftCollapse size="1.3rem" stroke={1.6} style={{ flexShrink: 0 }} />
              ) : (
                <IconLayoutSidebarLeftExpand size="1.3rem" stroke={1.6} style={{ flexShrink: 0 }} />
              )}
              {expanded && (
                <Text size="xs" fw={600} c="dimmed" truncate className={classes.label}>
                  En Croissant
                </Text>
              )}
            </UnstyledButton>
          </Tooltip>
        </AppShellSection>
      )}
      <AppShellSection grow>
        <Stack justify="center" gap={0}>
          {links}
        </Stack>
        <UnstyledButton
          className={cx(classes.link, "lichess-watch-link", { [classes.linkExpanded]: expanded })}
          aria-label="Lichess 观战"
          onClick={() => {
            setWatchOpen(true);
            handleNavigate();
          }}
        >
          <IconSearch size="1.35rem" stroke={1.6} style={{ flexShrink: 0 }} />
          {expanded && (
            <Text size="sm" fw={500} truncate className={classes.label}>
              观战
            </Text>
          )}
        </UnstyledButton>
      </AppShellSection>
      <LichessWatchModal opened={watchOpen} onClose={() => setWatchOpen(false)} />
      <AppShellSection>
        <Stack justify="center" gap={0}>
          <NavbarLink
            icon={IconSettings}
            label={t("SideBar.Settings")}
            url="/settings"
            expanded={expanded}
            onNavigate={handleNavigate}
          />
        </Stack>
      </AppShellSection>
    </>
  );
}
