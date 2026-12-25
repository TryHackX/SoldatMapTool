import './programEnd';
import { readFaults } from './readFaults';

/** Reads maps for the search for faults, a portion at a time, and ends with the server. */
process.once('disconnect', () => process.exit());
process.on('message', (files: string[]) => {
  process.send?.(files.map(readFaults));
});
