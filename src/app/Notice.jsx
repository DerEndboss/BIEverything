/** The one persistent live region of the app, plus a visible toast for refused drops and similar one-liners. */
export default function Notice({ text, announcement }) {
  return (
    <>
      <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {text || announcement}
      </p>
      <p className="toast" data-show={text ? "true" : "false"} aria-hidden="true">
        {text}
      </p>
    </>
  );
}
