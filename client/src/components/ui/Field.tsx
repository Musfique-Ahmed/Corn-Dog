import {
  createContext,
  forwardRef,
  InputHTMLAttributes,
  TextareaHTMLAttributes,
  SelectHTMLAttributes,
  ReactNode,
  useContext,
  useId,
} from 'react';

/* ---------- Field (label + control + help/error wrapper) ---------- */

/**
 * `FieldContext` lets a child control (Input, Select, Textarea) reuse the
 * id assigned by its enclosing `<Field label>`. Without this, patterns like
 *
 *   <Field label="Topic">
 *     <Input value={x} onChange={...} />
 *   </Field>
 *
 * render a label with no `for` attribute, because the Input's auto-id is
 * generated inside the Input and never makes it back to the wrapping Field.
 *
 * With the context, the Input opts into the Field's id, so the rendered
 * label and input are correctly associated — including when the child is
 * itself a Field-wrapping component (Select, Textarea).
 */
const FieldContext = createContext<string | undefined>(undefined);

export interface FieldProps {
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}

export function Field({ label, help, error, htmlFor, required, children, className }: FieldProps) {
  // If the caller didn't pass an htmlFor, mint one and expose it to descendants
  // so they can adopt it as their own id (and the label will then point at it).
  const autoLabelId = useId();
  const labelId = htmlFor ?? (label !== undefined ? autoLabelId : undefined);

  return (
    <FieldContext.Provider value={labelId}>
      <div className={['field', className ?? ''].filter(Boolean).join(' ')}>
        {label !== undefined && (
          <label className="field__label" htmlFor={labelId}>
            {label}
            {required ? <span aria-hidden="true" style={{ color: 'var(--danger)', marginLeft: 4 }}> *</span> : null}
          </label>
        )}
        {children}
        {help !== undefined && !error ? <span className="field__help">{help}</span> : null}
        {error !== undefined ? (
          <span className="field__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

/* ---------- Input ---------- */

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, help, error, id, required, className, ...rest },
  ref,
) {
  const fieldId = useContext(FieldContext);
  const autoId = useId();
  // Priority: explicit id > parent's field id > our own auto id
  const inputId = id ?? fieldId ?? autoId;
  if (label === undefined && help === undefined && error === undefined && !fieldId) {
    return (
      <input
        ref={ref}
        id={inputId}
        required={required}
        className={['input', className ?? ''].filter(Boolean).join(' ')}
        aria-invalid={error ? 'true' : undefined}
        {...rest}
      />
    );
  }
  return (
    <Field label={label} help={help} error={error} htmlFor={inputId} required={required}>
      <input
        ref={ref}
        id={inputId}
        required={required}
        className={['input', className ?? ''].filter(Boolean).join(' ')}
        aria-invalid={error ? 'true' : undefined}
        {...rest}
      />
    </Field>
  );
});

/* ---------- Textarea ---------- */

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, help, error, id, required, className, ...rest },
  ref,
) {
  const fieldId = useContext(FieldContext);
  const autoId = useId();
  const inputId = id ?? fieldId ?? autoId;
  return (
    <Field label={label} help={help} error={error} htmlFor={inputId} required={required}>
      <textarea
        ref={ref}
        id={inputId}
        required={required}
        className={['textarea', className ?? ''].filter(Boolean).join(' ')}
        aria-invalid={error ? 'true' : undefined}
        {...rest}
      />
    </Field>
  );
});

/* ---------- Select ---------- */

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, help, error, id, required, className, children, ...rest },
  ref,
) {
  const fieldId = useContext(FieldContext);
  const autoId = useId();
  const inputId = id ?? fieldId ?? autoId;
  return (
    <Field label={label} help={help} error={error} htmlFor={inputId} required={required}>
      <select
        ref={ref}
        id={inputId}
        required={required}
        className={['select', className ?? ''].filter(Boolean).join(' ')}
        aria-invalid={error ? 'true' : undefined}
        {...rest}
      >
        {children}
      </select>
    </Field>
  );
});
