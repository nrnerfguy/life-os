// Settings that belong only to the Mac app's website sync setup. They stay on
// this Mac and never go into backup files or another machine.
export const SYNC_SECRET_KEYS = ['sync_key', 'sync_url'];

export const SYNC_TRANSIENT_KEYS = [
  'sync_auto',
  'sync_last_at',
  'sync_last_error',
  'sync_mac_hash',
];
