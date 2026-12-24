import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Problem } from './problem';

const SUGGESTIONS = ['Where is my order?', 'Why is it taking so long?'];

export function Support({ orderId }: { orderId: string }) {
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState<{ question: string; answer?: string; error?: Error } | null>(null);
  const reply = useRef<HTMLDivElement>(null);
  const waiting = asked !== null && !asked.answer && !asked.error;

  // On a phone the reply would otherwise appear below the screen.
  useEffect(() => {
    if (asked) reply.current!.scrollIntoView({ block: 'nearest' });
  }, [asked]);

  async function ask(text: string) {
    if (!text.trim() || waiting) return;
    setAsked({ question: text });
    setQuestion('');
    try {
      const { answer } = await api.ask(orderId, text);
      setAsked({ question: text, answer });
    } catch (error) {
      setAsked({ question: text, error: error as Error });
    }
  }

  return (
    <section className="support">
      <h2>Ask about this order</h2>
      <div className="suggestions">
        {SUGGESTIONS.map((text) => (
          <button key={text} type="button" disabled={waiting} onClick={() => ask(text)}>
            {text}
          </button>
        ))}
      </div>
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void ask(question);
        }}
      >
        <input
          aria-label="Your question"
          placeholder="Or type your own question"
          value={question}
          maxLength={500}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button className="add" disabled={waiting}>
          Ask
        </button>
      </form>
      <div ref={reply} className="reply" aria-live="polite">
        {asked && <p className="asked">{asked.question}</p>}
        {waiting && <p className="hint">Checking your order…</p>}
        {asked?.answer && <p className="answer">{asked.answer}</p>}
        {asked?.error && <Problem error={asked.error} />}
      </div>
    </section>
  );
}
