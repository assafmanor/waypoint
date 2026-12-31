import { assistantCopy } from '../../i18n/he-assistant';
import { AssistantScreen } from './AssistantScreen';

/** `/assistant/approve/:approvalId`: one waiting change, opened from the assistant's link. */
export default function AssistantApproval() {
  return <AssistantScreen title={assistantCopy.approval.title} />;
}
