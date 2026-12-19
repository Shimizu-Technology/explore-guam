import { escapeHtml } from './escapeHtml';
import { DISCLAIMERS, MODELED_FEATURES_NOTICE, SOURCE_CREDITS } from '../data/sources';
import { iconAlert, iconClose, iconExternalLink, iconLocalModel, iconRemove } from './icons';

export function renderSourcesModalMarkup(): string {
  const sourceItems = SOURCE_CREDITS.map((credit) => {
    const badgeClass =
      credit.status === 'active' ? 'source-badge--active' : 'source-badge--planned';
    const badgeText = credit.status === 'active' ? 'In use' : 'Planned 3D layer';
    const licenseLink = credit.licenseUrl
      ? `<a class="source-link" href="${escapeHtml(credit.licenseUrl)}" target="_blank" rel="noopener noreferrer">
           License (${escapeHtml(credit.license)}) ${iconExternalLink()}
         </a>`
      : '';

    return `<li class="source-item">
      <div class="source-item-top">
        <h4 class="source-item-title">${escapeHtml(credit.title)}</h4>
        <span class="source-badge ${badgeClass}">${badgeText}</span>
      </div>
      <p class="source-meta"><strong>Agency &amp; vintage:</strong> ${escapeHtml(credit.agency)} · ${escapeHtml(credit.vintage)}</p>
      <p class="source-meta"><strong>License:</strong> ${escapeHtml(credit.license)}</p>
      <p class="source-meta"><strong>Provenance:</strong> ${escapeHtml(credit.provenance)}</p>
      <p class="source-meta"><strong>Transformations &amp; edits:</strong> ${escapeHtml(credit.edits)}</p>
      <div class="source-links">
        <a class="source-link" href="${escapeHtml(credit.sourceUrl)}" target="_blank" rel="noopener noreferrer">
          ${escapeHtml(credit.linkLabel)} ${iconExternalLink()}
        </a>
        ${licenseLink}
      </div>
    </li>`;
  }).join('\n');

  const disclaimerItems = DISCLAIMERS.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n');

  return `<div class="modal-backdrop" data-testid="sources-backdrop" hidden>
    <div
      class="modal-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sources-modal-title"
      data-testid="sources-dialog"
      tabindex="-1"
    >
      <div class="modal-header">
        <h2 class="modal-title" id="sources-modal-title">Sources, Provenance &amp; Notices</h2>
        <button
          type="button"
          class="icon-btn"
          data-testid="sources-close-btn"
          aria-label="Close Sources and Credits"
        >
          ${iconClose()}
        </button>
      </div>
      <div class="modal-content">
        <section
          class="local-model-section"
          data-testid="local-model-section"
          aria-labelledby="local-model-heading"
          hidden
        >
          <h3 class="section-heading" id="local-model-heading">Compare a local exterior model</h3>
          <p class="modeled-copy">
            Choose a local exterior model file from this device to compare it in place on this street.
            The file stays in this tab only — nothing is uploaded, saved or shared.
          </p>
          <p class="modeled-copy" data-testid="local-model-format-hint">
            Use a JSON file up to 256 KB in the Explore Guam local exterior format, made for one building within 30 m of Lirio Avenue.
          </p>
          <ul class="local-model-notes">
            <li><strong>Local to this tab:</strong> removed when you choose Remove, leave this street, reload or lose 3D graphics.</li>
            <li><strong>Estimated geometry:</strong> exterior comparison is illustrative and leaves street collisions and flight clearances unchanged.</li>
            <li><strong>On-screen visibility:</strong> showing a model on screen may reveal its location to anyone viewing or recording your screen.</li>
            <li><strong>The file identifies its building:</strong> anyone who has the file and public building outlines can work out which building it is. Keep it private.</li>
          </ul>
          <div class="local-model-actions">
            <input
              type="file"
              class="sr-only"
              accept=".json,application/json"
              data-testid="local-model-input"
              tabindex="-1"
              aria-hidden="true"
              disabled
            />
            <button
              type="button"
              class="control-btn control-btn--primary local-model-choose-btn"
              data-testid="local-model-choose-btn"
              disabled
            >
              ${iconLocalModel()}
              <span class="local-model-choose-text">
                <span data-testid="local-model-choose-label">Choose local model</span>
                <span class="local-model-choose-sizer" aria-hidden="true">Choose local model</span>
                <span class="local-model-choose-sizer" aria-hidden="true">Replace local model</span>
              </span>
            </button>
            <button
              type="button"
              class="control-btn"
              data-testid="local-model-remove-btn"
              disabled
            >
              ${iconRemove()}
              <span>Remove</span>
            </button>
          </div>
          <p
            class="local-model-status"
            data-testid="local-model-status"
            data-status="hidden"
            role="status"
            aria-live="polite"
          ></p>
        </section>

        <section class="warning-box" aria-label="Important map notices">
          <h3 class="warning-box-title">${iconAlert()} Not for navigation · Reference only</h3>
          <ul class="warning-list">
            ${disclaimerItems}
          </ul>
        </section>

        <section>
          <h3 class="section-heading">Modeled &amp; illustrative features</h3>
          <p class="modeled-copy">${escapeHtml(MODELED_FEATURES_NOTICE)}</p>
        </section>

        <section>
          <h3 class="section-heading">Geographic inputs &amp; credits (EPSG:8693)</h3>
          <ul class="source-list">
            ${sourceItems}
          </ul>
        </section>
      </div>
    </div>
  </div>`;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.hasAttribute('hidden') && el.offsetParent !== null,
  );
}
