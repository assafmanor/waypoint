import { assistantCopy } from '../../i18n/he-assistant';
import { AssistantScreen } from './AssistantScreen';

/** `/settings/assistants`: what is connected, and disconnecting it. */
export default function ConnectedAssistants() {
  return <AssistantScreen title={assistantCopy.connected.title} />;
}
