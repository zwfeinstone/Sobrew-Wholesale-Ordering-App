import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ButtonPressLock } from '@/components/button-press-lock';

const effects = vi.hoisted(() => ({ cleanup: undefined as undefined | (() => void) }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (setup: () => (() => void) | undefined) => { effects.cleanup = setup(); },
}));

class FixtureForm {
  constructor(readonly method: string, readonly action: string | null) {}
  getAttribute(name: string) { return name === 'action' ? this.action : null; }
}

type Listener = (event: Event) => void;
const documentListeners = new Map<string, Listener>();
const windowListeners = new Map<string, Listener>();

function listenersFor(listeners: Map<string, Listener>) {
  return {
    addEventListener: (name: string, listener: Listener) => listeners.set(name, listener),
    removeEventListener: (name: string) => listeners.delete(name),
  };
}

function formEvent(name: string, form: FixtureForm) {
  documentListeners.get(name)!({ target: form } as unknown as Event);
}

function submit(form: FixtureForm, options: { mode?: 'action' | 'cancel'; submitter?: HTMLElement } = {}) {
  const event = {
    target: form,
    submitter: options.submitter ?? null,
    eventPhase: Number(Event.CAPTURING_PHASE),
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation: vi.fn(),
  };
  documentListeners.get('submit')!(event as unknown as Event);
  if (!event.defaultPrevented && options.mode) {
    event.preventDefault();
    if (options.mode === 'action') formEvent('formdata', form);
  }
  event.eventPhase = Event.NONE;
  return event.stopImmediatePropagation.mock.calls.length === 0;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('HTMLFormElement', FixtureForm);
  vi.stubGlobal('document', listenersFor(documentListeners));
  vi.stubGlobal('window', listenersFor(windowListeners));
  ButtonPressLock();
});

afterEach(() => {
  effects.cleanup?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('duplicate mutation submissions', () => {
  it('leaves ordinary button clicks and consecutive GET filters to their controls', () => {
    expect(documentListeners.has('click')).toBe(false);
    const form = new FixtureForm('GET', '/admin/payroll');
    expect(submit(form)).toBe(true);
    expect(submit(form)).toBe(true);
  });

  it.each([
    new FixtureForm('POST', ''),
    new FixtureForm('GET', 'javascript:throw new Error()'),
  ])('guards an action until commit, then accepts another submission immediately', (form) => {
    expect(submit(form, { mode: 'action' })).toBe(true);
    vi.advanceTimersByTime(9000);
    expect(submit(form)).toBe(false);
    formEvent('reset', form);
    expect(submit(form, { mode: 'action' })).toBe(true);
    formEvent('reset', form);
    expect(submit(form, { mode: 'action' })).toBe(true);
  });

  it('guards an action selected by an external submit button', () => {
    const form = new FixtureForm('GET', null);
    const submitter = { getAttribute: (name: string) => name === 'formaction' ? 'javascript:throw new Error()' : null } as HTMLElement;
    expect(submit(form, { mode: 'action', submitter })).toBe(true);
    expect(submit(form, { mode: 'action', submitter })).toBe(false);
    formEvent('reset', form);
    expect(submit(form, { mode: 'action', submitter })).toBe(true);
  });

  it('accepts an immediate correction after validation canceled the submit', () => {
    const form = new FixtureForm('POST', '');
    expect(submit(form, { mode: 'cancel' })).toBe(true);
    // An unrelated later read of the form must not turn a cancellation into a pending action.
    formEvent('formdata', form);
    expect(submit(form, { mode: 'action' })).toBe(true);
  });

  it('allows a new form even when it replaces the submitted form in the same location', () => {
    expect(submit(new FixtureForm('POST', ''), { mode: 'action' })).toBe(true);
    expect(submit(new FixtureForm('POST', ''), { mode: 'action' })).toBe(true);
  });

  it('guards a native POST and releases it when the page is restored from history', () => {
    const form = new FixtureForm('POST', '/api/admin/users/new');
    expect(submit(form)).toBe(true);
    expect(submit(form)).toBe(false);
    windowListeners.get('pageshow')!(new Event('pageshow'));
    expect(submit(form)).toBe(false);
    windowListeners.get('pageshow')!(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(submit(form)).toBe(true);
  });

  it('bounds native POST retries when a download leaves the same document open', () => {
    const form = new FixtureForm('POST', '/api/admin/quickbooks/invoices/download');
    expect(submit(form)).toBe(true);
    expect(submit(form)).toBe(false);
    vi.advanceTimersByTime(8000);
    expect(submit(form)).toBe(true);
  });
});
