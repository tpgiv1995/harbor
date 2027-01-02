import React from 'react';

// The pictures in the + menu and above the list of commands, on the desktop and the phone.
const PlusIcon = ({ children, ...props }) => (
  <svg className="plus-action-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
    {children}
  </svg>
);

const IconMic = (props) => (
  <PlusIcon {...props}>
    <rect x="9" y="3" width="6" height="10" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <line x1="12" y1="18" x2="12" y2="21" />
    <line x1="8" y1="21" x2="16" y2="21" />
  </PlusIcon>
);

// Sound waves, so live voice never reads as a second dictation mic.
const IconWaves = (props) => (
  <PlusIcon {...props}>
    <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
  </PlusIcon>
);

// The two messages to several sessions: the signal struck through, and the signal back.
const IconWifiOff = (props) => (
  <PlusIcon {...props}>
    <path d="M3 9a13.5 13.5 0 0 1 18 0M6.500 13a8.500 8.500 0 0 1 11 0M10 16.800a3.500 3.500 0 0 1 4 0M12 20v.1M4 4l16 16" />
  </PlusIcon>
);

const IconWifi = (props) => (
  <PlusIcon {...props}>
    <path d="M3 9a13.5 13.5 0 0 1 18 0M6.500 13a8.500 8.500 0 0 1 11 0M10 16.800a3.500 3.500 0 0 1 4 0M12 20v.1" />
  </PlusIcon>
);

const IconWorkflow = (props) => (
  <PlusIcon viewBox="0 -1 24 24" {...props}>
    <path d="M6 7h5l2 3h5" />
    <circle cx="6" cy="7" r="2" />
    <circle cx="18" cy="10" r="2" />
    <path d="M6 17h12" />
  </PlusIcon>
);

// A document with a plus, never a paperclip.
const IconAttach = (props) => (
  <PlusIcon viewBox="0 0 20 20" {...props}>
    <path d="M6 2.600h5.300l4.200 4.200V16a1.400 1.400 0 0 1-1.400 1.400H6A1.400 1.400 0 0 1 4.600 16V4A1.400 1.400 0 0 1 6 2.600Z" strokeWidth="1.5" />
    <path d="M11 2.800v4.200h4.200M10 10.400v4.400M7.800 12.600h4.400" strokeWidth="1.5" />
  </PlusIcon>
);

const IconFormat = (props) => (
  <PlusIcon {...props}>
    <path d="M3 17 7 7l4 10M4.200 14h5.600M20.200 11.600V17M20.200 14.300a2.700 2.700 0 1 1-5.400 0 2.700 2.700 0 0 1 5.400 0Z" />
  </PlusIcon>
);

const IconFolder = (props) => (
  <PlusIcon viewBox="0 0.5 24 24" {...props}>
    <path d="M4 7h6l2 2h8v9H4z" />
  </PlusIcon>
);

const IconHandoff = (props) => (
  <PlusIcon {...props}>
    <path d="M4 9a8 8 0 0 1 14-3l2 2" />
    <path d="M20 4v4h-4" />
    <path d="M20 15a8 8 0 0 1-14 3l-2-2" />
    <path d="M4 20v-4h4" />
  </PlusIcon>
);

export { IconMic, IconWaves, IconWifiOff, IconWifi, IconWorkflow, IconAttach, IconFolder, IconHandoff, IconFormat };
