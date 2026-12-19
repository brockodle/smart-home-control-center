import DevDebugPanel from './DevDebugPanel';
import { useDevDebugTriggers } from '../lib/useDevDebugTriggers';

/** Keyboard + corner-gesture listeners and the debug drawer. */
export default function DevDebugHost() {
  useDevDebugTriggers(true);
  return <DevDebugPanel />;
}
