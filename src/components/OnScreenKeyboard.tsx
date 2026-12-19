import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import Keyboard from 'react-simple-keyboard';
import 'react-simple-keyboard/build/css/index.css';
import { suppressOskBlurClose, useOsk, type OskTarget } from '../lib/osk';

const LAYOUT = {
  default: [
    'q w e r t y u i o p',
    'a s d f g h j k l',
    '{shift} z x c v b n m {bksp}',
    '{symbols} , {space} . {enter}',
  ],
  shift: [
    'Q W E R T Y U I O P',
    'A S D F G H J K L',
    '{shift} Z X C V B N M {bksp}',
    '{symbols} , {space} . {enter}',
  ],
  symbols: [
    '1 2 3 4 5 6 7 8 9 0',
    '- / : ; ( ) $ & @ "',
    "{more} . , ? ! ' {bksp}",
    '{abc} {space} {enter}',
  ],
  symbols2: [
    // {{ / }} are literal braces (simple-keyboard escapes).
    '[ ] {{ }} # % ^ * + =',
    '_ \\ | ~ < > € £ ¥ •',
    "{symbols} . , ? ! ' {bksp}",
    '{abc} {space} {enter}',
  ],
};

const DISPLAY = {
  '{bksp}': '⌫',
  '{enter}': 'return',
  '{shift}': '⇧',
  '{space}': 'space',
  '{symbols}': '?123',
  '{more}': '#+=',
  '{abc}': 'ABC',
};

type OskLayoutName = 'default' | 'shift' | 'symbols' | 'symbols2';

function promptLabel(source: OskTarget | null): string {
  if (!source) return 'Select a field';
  const aria = source.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const ph = source.getAttribute('placeholder')?.trim();
  if (ph) return ph;
  return 'Edit';
}

function sharedPromptFieldProps(opts: {
  source: OskTarget | null;
  nativeInput: boolean;
  syncProxyToSource: () => void;
  commit: () => void;
  placeCaretAtPoint: (x: number, y: number) => void;
}) {
  const { source, nativeInput, syncProxyToSource, commit, placeCaretAtPoint } = opts;
  return {
    disabled: !source,
    onInput: () => syncProxyToSource(),
    onPointerUp: (e: PointerEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (!source || e.pointerType === 'mouse') return;
      placeCaretAtPoint(e.clientX, e.clientY);
    },
    onClick: (e: MouseEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (!source) return;
      placeCaretAtPoint(e.clientX, e.clientY);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || nativeInput)) {
        if (!nativeInput || e.metaKey || e.ctrlKey) {
          e.preventDefault();
          commit();
        }
      }
    },
  };
}

function CaretButton({
  label,
  disabled,
  onPress,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      className="osk__prompt-caret"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => {
        e.preventDefault();
        suppressOskBlurClose(true);
        onPress();
      }}
      onPointerUp={() => {
        window.setTimeout(() => suppressOskBlurClose(false), 0);
      }}
      onPointerCancel={() => suppressOskBlurClose(false)}
    >
      {label === 'Move cursor left' ? '‹' : '›'}
    </button>
  );
}

export default function OnScreenKeyboard() {
  const {
    visible,
    enabled,
    showKeyboard,
    mode,
    close,
    insertText,
    backspace,
    pressEnter,
    commit,
    setDockHeight,
    dockBottom,
    source,
    registerProxy,
    syncProxyToSource,
    moveCursor,
    placeCaretAtPoint,
  } = useOsk();
  const [layoutName, setLayoutName] = useState<OskLayoutName>('default');
  const [session, setSession] = useState(0);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const proxyRef = useRef<OskTarget | null>(null);
  const keyboardRef = useRef<{ setInput?: (v: string) => void } | null>(null);
  const multiline = source instanceof HTMLTextAreaElement;
  // Prompt mode uses the device keyboard — allow normal inputmode.
  const nativeInput = mode === 'prompt';

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el || !visible || !enabled) {
      setDockHeight(0);
      return;
    }
    const measure = () => setDockHeight(el.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [visible, enabled, setDockHeight, layoutName, multiline, source, session, showKeyboard]);

  useEffect(() => {
    if (!visible || !enabled) return;
    setSession((n) => n + 1);
    setLayoutName('default');
  }, [visible, enabled, source]);

  useEffect(() => {
    if (!visible || !enabled) return;
    const seed = source?.value ?? '';
    keyboardRef.current?.setInput?.(seed);
  }, [visible, enabled, source, session]);

  useEffect(() => {
    return () => registerProxy(null);
  }, [registerProxy]);

  if (!enabled || !visible) return null;

  const label = promptLabel(source);
  const seed = source?.value ?? '';
  const fieldProps = sharedPromptFieldProps({
    source,
    nativeInput,
    syncProxyToSource,
    commit,
    placeCaretAtPoint,
  });

  return createPortal(
    <div
      ref={dockRef}
      className={`osk${showKeyboard ? '' : ' osk--prompt-only'}`}
      role="group"
      aria-label={showKeyboard ? 'On-screen keyboard' : 'Edit field'}
      style={dockBottom > 0 ? { bottom: dockBottom } : undefined}
      onPointerDown={(e) => {
        const t = e.target;
        if (
          t instanceof Element &&
          t.closest('.osk__prompt-input, .osk__prompt-caret, .osk__prompt-confirm')
        ) {
          suppressOskBlurClose(true);
          return;
        }
        suppressOskBlurClose(true);
        if (showKeyboard) e.preventDefault();
        proxyRef.current?.focus({ preventScroll: true });
      }}
      onPointerUp={() => {
        window.setTimeout(() => suppressOskBlurClose(false), 0);
      }}
      onPointerCancel={() => suppressOskBlurClose(false)}
    >
      <div className="osk__bar">
        <span className="osk__hint">{source ? 'Editing…' : 'Select a field'}</span>
        <button type="button" className="osk__hide" aria-label="Hide keyboard" onClick={close}>
          ▾
        </button>
      </div>

      <div className="osk__prompt">
        <label className="osk__prompt-label" htmlFor="osk-proxy-field">
          {label}
        </label>
        <div className="osk__prompt-row">
          <CaretButton
            label="Move cursor left"
            disabled={!source}
            onPress={() => moveCursor(-1)}
          />
          {multiline ? (
            <textarea
              id="osk-proxy-field"
              key={`area-${session}`}
              ref={(el) => {
                proxyRef.current = el;
                registerProxy(el);
              }}
              className="osk__prompt-input osk__prompt-input--area"
              data-osk-proxy="1"
              inputMode={nativeInput ? 'text' : 'none'}
              rows={3}
              defaultValue={seed}
              placeholder={source ? undefined : 'Tap a field to edit'}
              {...fieldProps}
            />
          ) : (
            <input
              id="osk-proxy-field"
              key={`input-${session}`}
              ref={(el) => {
                proxyRef.current = el;
                registerProxy(el);
              }}
              className="osk__prompt-input"
              data-osk-proxy="1"
              type="text"
              inputMode={nativeInput ? 'text' : 'none'}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              defaultValue={seed}
              placeholder={source ? undefined : 'Tap a field to edit'}
              {...fieldProps}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit();
                  return;
                }
                fieldProps.onKeyDown(e);
              }}
            />
          )}
          <CaretButton
            label="Move cursor right"
            disabled={!source}
            onPress={() => moveCursor(1)}
          />
          <button
            type="button"
            className="osk__prompt-confirm"
            disabled={!source}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              commit();
            }}
          >
            OK
          </button>
        </div>
      </div>

      {showKeyboard ? (
        <Keyboard
          keyboardRef={(r) => {
            keyboardRef.current = r;
          }}
          layoutName={layoutName}
          layout={LAYOUT}
          display={DISPLAY}
          theme="hg-theme-default osk__board"
          buttonTheme={[
            { class: 'osk__key--wide', buttons: '{space}' },
            {
              class: 'osk__key--action',
              buttons: '{bksp} {enter} {shift} {symbols} {abc} {more}',
            },
          ]}
          onKeyPress={(button) => {
            if (button === '{shift}') {
              setLayoutName((n) => (n === 'shift' ? 'default' : 'shift'));
              return;
            }
            if (button === '{symbols}') {
              setLayoutName((n) => (n === 'symbols' ? 'default' : 'symbols'));
              return;
            }
            if (button === '{more}') {
              setLayoutName('symbols2');
              return;
            }
            if (button === '{abc}') {
              setLayoutName('default');
              return;
            }
            if (button === '{bksp}') {
              backspace();
              return;
            }
            if (button === '{enter}') {
              pressEnter();
              return;
            }
            if (button === '{space}') {
              insertText(' ');
              return;
            }
            // Escaped braces from simple-keyboard layouts ({{ / }}).
            if (button === '{{') {
              insertText('{');
              return;
            }
            if (button === '}}') {
              insertText('}');
              return;
            }
            if (button.startsWith('{') && button.endsWith('}')) return;
            insertText(button);
            if (layoutName === 'shift') setLayoutName('default');
          }}
        />
      ) : null}
    </div>,
    document.body
  );
}
