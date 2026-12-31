import { useState } from 'react';
import { CONTROL_ICON } from '../../constants';
import { assistantCopy } from '../../i18n/he-assistant';
import { assistantAddress, assistantMay, assistantsAreOn } from '../../lib/assistant-access';
import { useAssistantConnections } from '../../lib/useAssistantConnections';
import { useTripList } from '../../lib/useTripList';
import { useAuth } from '../../state/auth-state';
import { Icon } from '../../ui/Icon';
import { ChoiceGrid } from '../../ui/primitives/ChoiceGrid';
import { FormError } from '../../ui/primitives/FormError';
import { useToast } from '../../ui/Toast';
import { AssistantLink } from './AssistantLink';
import { AssistantScreen } from './AssistantScreen';
import './assistant.css';

const copy = assistantCopy.connect;

/** Where each assistant takes an address. Any other works too; these only save the search. */
const ASSISTANTS = [
  { id: 'claude', name: 'Claude', page: 'https://claude.ai/customize/connectors' },
  { id: 'chatgpt', name: 'ChatGPT', page: 'https://chatgpt.com/plugins' },
  { id: 'gemini', name: 'Gemini', page: 'https://gemini.google.com' },
  { id: 'other', name: copy.other, page: null },
] as const;
type AssistantId = (typeof ASSISTANTS)[number]['id'];

/** `/settings/assistants/connect`: pick an assistant, copy the address, paste it there. Once
 *  something is connected, sentences to try take the page over. */
export default function ConnectAssistant() {
  const { me } = useAuth();
  return (
    // No children is the frame's own "not ready" state.
    <AssistantScreen title={copy.title}>{assistantsAreOn(me) && <Connect />}</AssistantScreen>
  );
}

function Connect() {
  const { me } = useAuth();
  const { connections } = useAssistantConnections();
  const noTrips = useTripList()?.length === 0;
  const firstTrip = noTrips && assistantMay(me, 'plans');
  /** How many there were when the person asked to add another; one more ends the asking. */
  const [addingTo, setAddingTo] = useState<number | null>(null);
  const names = (connections ?? [])
    .filter((c) => c.permissions.includes('read'))
    .map((c) => c.name);
  const adding = addingTo !== null && names.length <= addingTo;

  if (names.length === 0 || adding) return <Steps noTrips={noTrips} firstTrip={firstTrip} />;
  return (
    <>
      <AssistantLink done />
      <Examples names={names} firstTrip={firstTrip} />
      <button type="button" className="asst-quiet" onClick={() => setAddingTo(names.length)}>
        {assistantCopy.examples.another}
      </button>
    </>
  );
}

function Steps({ noTrips, firstTrip }: { noTrips: boolean; firstTrip: boolean }) {
  const toast = useToast();
  const [id, setId] = useState<AssistantId>('claude');
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const address = assistantAddress();
  const assistant = ASSISTANTS.find((a) => a.id === id)!;

  const copyAddress = () =>
    navigator.clipboard.writeText(address).then(
      () => {
        setFailed(false);
        setCopied(true);
        toast(CONTROL_ICON.clipboard, copy.copied);
      },
      () => setFailed(true),
    );

  // One loud button at a time: the next thing to do.
  const openIsNext = copied && assistant.page !== null;
  return (
    <>
      <AssistantLink />
      <h2 className="asst-title">{copy.which}</h2>
      {firstTrip && <p className="asst-foot asst-under">{copy.firstTrip}</p>}
      <ChoiceGrid
        options={ASSISTANTS.map((a) => ({ value: a.id, icon: '', label: a.name }))}
        value={id}
        onChange={setId}
        ariaLabel={copy.which}
      />
      <ol className="set-card asst-steps">
        <li>
          <div>
            <b>{copy.copyStep}</b>
            <bdi className="asst-url">{address}</bdi>
            {failed && <FormError>{copy.copyFailed}</FormError>}
            <button
              type="button"
              className={`asst-primary${openIsNext ? ' is-second' : ''}`}
              onClick={() => void copyAddress()}
            >
              <Icon name={copied ? 'check' : 'clipboard'} />{' '}
              {copied ? copy.copiedButton : copy.copy}
            </button>
          </div>
        </li>
        <li>
          <div>
            <b>{assistant.page ? copy.pasteStep(assistant.name) : copy.pasteStepOther}</b>
            <span className="asst-sub">{copy.where[id]}</span>
            {copy.limit[id] && <span className="asst-sub">{copy.limit[id]}</span>}
            {assistant.page && (
              <a
                className={`asst-primary${openIsNext ? '' : ' is-second'}`}
                href={assistant.page}
                target="_blank"
                rel="noreferrer"
              >
                {copy.open(assistant.name)}
              </a>
            )}
          </div>
        </li>
      </ol>
      {!noTrips && <p className="asst-foot">{copy.fallback}</p>}
    </>
  );
}

function Examples({ names, firstTrip }: { names: string[]; firstTrip: boolean }) {
  const toast = useToast();
  const [failed, setFailed] = useState(false);
  const words = assistantCopy.examples;
  const sentences = firstTrip ? [words.firstTrip] : words.sentences;

  const copySentence = (sentence: string) =>
    navigator.clipboard.writeText(sentence).then(
      () => {
        setFailed(false);
        toast(CONTROL_ICON.clipboard, words.copied);
      },
      () => setFailed(true),
    );

  return (
    <section className="asst-examples" aria-labelledby="asst-examples-title">
      <h2 id="asst-examples-title">{words.title(names)}</h2>
      <p>{firstTrip ? words.firstTripHint : words.hint}</p>
      <div className="set-card">
        {sentences.map((sentence) => (
          <button
            key={sentence}
            type="button"
            className="asst-example"
            aria-label={words.copy(sentence)}
            onClick={() => void copySentence(sentence)}
          >
            <span>{sentence}</span>
            <Icon name="clipboard" />
          </button>
        ))}
      </div>
      {failed && <FormError>{assistantCopy.connect.copyFailed}</FormError>}
    </section>
  );
}
