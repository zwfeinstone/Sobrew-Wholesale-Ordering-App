'use client';

import { useEffect } from 'react';

// A native POST can return a download or the user can stop navigation. The
// browser exposes no completion event in those cases, so bound its retry guard.
const NATIVE_POST_LOCK_MS = 8000;

type Submission = {
  event: SubmitEvent;
  startedAt: number;
  actionForm: boolean;
  actionStarted: boolean;
};

export function ButtonPressLock() {
  useEffect(() => {
    let submissions = new WeakMap<HTMLFormElement, Submission>();

    function handleSubmit(event: SubmitEvent) {
      const form = event.target;
      if (event.defaultPrevented || !(form instanceof HTMLFormElement)) return;

      const action = event.submitter?.getAttribute('formaction') ?? form.getAttribute('action');
      const method = event.submitter?.getAttribute('formmethod') ?? form.method;
      // Hydrated function actions may have the default GET method and a JS
      // action URL. Server-rendered actions use an empty POST action.
      const clientActionUrl = action?.startsWith('javascript:') === true;
      if (method.toLowerCase() !== 'post' && !clientActionUrl) return;

      const previous = submissions.get(form);
      if (previous && (previous.actionStarted || (
        !previous.event.defaultPrevented && Date.now() - previous.startedAt < NATIVE_POST_LOCK_MS
      ))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      submissions.set(form, {
        event,
        startedAt: Date.now(),
        actionForm: action === '' || clientActionUrl,
        actionStarted: false,
      });
    }

    function handleFormData(event: Event) {
      if (!(event.target instanceof HTMLFormElement)) return;
      const submission = submissions.get(event.target);
      // React prevents the submit and reads FormData synchronously to dispatch
      // an action. A validation handler that only cancels the submit can retry.
      if (submission?.actionForm && submission.event.defaultPrevented && submission.event.eventPhase !== Event.NONE) {
        submission.actionStarted = true;
      }
    }

    function handleReset(event: Event) {
      // React resets a retained form when its action commits. A replacement
      // form already has its own identity in the WeakMap.
      if (event.target instanceof HTMLFormElement) submissions.delete(event.target);
    }

    function handlePageShow(event: PageTransitionEvent) {
      if (event.persisted) submissions = new WeakMap();
    }

    document.addEventListener('submit', handleSubmit, true);
    document.addEventListener('formdata', handleFormData, true);
    document.addEventListener('reset', handleReset, true);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      document.removeEventListener('submit', handleSubmit, true);
      document.removeEventListener('formdata', handleFormData, true);
      document.removeEventListener('reset', handleReset, true);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  return null;
}
