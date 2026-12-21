import React, { useEffect } from 'react';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { DialogFooter, DialogShell, dialogPrimaryButtonStyle } from '@/components/common/DialogShell';
import { WHATS_NEW_HIGHLIGHTS, WHATS_NEW_RELEASE_ID, type WhatsNewSection } from '@/features/app/whatsNew';
import { setUiPreferences } from '@/features/app/uiPreferences';

// Smooth UI Phase 2 D3: static release notes, opened from Help or once per release at startup.
const WHATS_NEW_WINDOW_ID = 'whats-new-dialog';

export function WhatsNewDialog() {
  const isOpen = useUiStore((state) => state.whatsNewDialogOpen);
  const closeDialog = useUiStore((state) => state.closeWhatsNewDialog);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  useEffect(() => {
    registerWindow({
      id: WHATS_NEW_WINDOW_ID,
      title: "What's New",
      bounds: { x: 220, y: 110, width: 560, height: 520 },
      minWidth: 420,
      minHeight: 320,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (isOpen) {
      openWindow(WHATS_NEW_WINDOW_ID);
      focusWindow(WHATS_NEW_WINDOW_ID);
    } else {
      closeWindow(WHATS_NEW_WINDOW_ID);
    }
  }, [isOpen, openWindow, focusWindow, closeWindow]);

  if (!isOpen) return null;

  const handleClose = () => {
    void setUiPreferences({ whatsNewLastSeenVersion: WHATS_NEW_RELEASE_ID });
    closeDialog();
  };

  return (
    <FloatingWindow id={WHATS_NEW_WINDOW_ID} onClose={handleClose}>
      <WhatsNewContent sections={WHATS_NEW_HIGHLIGHTS} onClose={handleClose} />
    </FloatingWindow>
  );
}

export interface WhatsNewContentProps {
  sections: readonly WhatsNewSection[];
  onClose: () => void;
}

/** Presentational body; exported so it can be rendered statically in tests. */
export function WhatsNewContent({ sections, onClose }: WhatsNewContentProps) {
  return (
    <DialogShell
      subtitle="Highlights from the Smooth UI updates."
      footer={
        <DialogFooter
          primary={
            <button type="button" style={dialogPrimaryButtonStyle} onClick={onClose} autoFocus>
              Got it
            </button>
          }
        />
      }
    >
      <div data-whats-new="content" style={contentStyle}>
        {sections.map((section) => (
          <section key={section.title} data-whats-new="section">
            <h3 style={sectionTitleStyle}>{section.title}</h3>
            <ul style={listStyle}>
              {section.items.map((item) => (
                <li key={item} style={itemStyle}>
                  {item}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </DialogShell>
  );
}

const contentStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
};

const sectionTitleStyle: React.CSSProperties = {
  margin: '0 0 6px',
  fontSize: 'calc(var(--ui-font-size) + 1px)',
  fontWeight: 600,
  color: 'var(--text)',
};

const listStyle: React.CSSProperties = {
  margin: 0,
  paddingLeft: 18,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const itemStyle: React.CSSProperties = {
  fontSize: 'var(--ui-font-size)',
  lineHeight: 1.45,
  color: 'var(--text-dim)',
};
