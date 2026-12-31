import { assistantCopy } from '../../i18n/he-assistant';
import { AssistantScreen } from './AssistantScreen';

/** `/assistant/permission/:requestId`: what a new assistant may do. Sign-in lands here. */
export default function AssistantPermission() {
  return <AssistantScreen title={assistantCopy.permission.title} />;
}
