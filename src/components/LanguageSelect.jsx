import { supportedLanguages } from "../i18n/translations";

export default function LanguageSelect({ id, value, onChange, className = "" }) {
  return (
    <select
      aria-label="Language"
      title="Language"
      id={id}
      className={`care-language-select ${className}`.trim()}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {supportedLanguages.map(({ code, label, nativeLabel }) => (
        <option key={code} value={code}>
          {nativeLabel === label ? label : `${nativeLabel} · ${label}`}
        </option>
      ))}
    </select>
  );
}
