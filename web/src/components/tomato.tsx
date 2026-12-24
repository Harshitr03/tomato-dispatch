export function Tomato({ className }: { className?: string }) {
  return (
    <svg className={`tomato ${className ?? ''}`} viewBox="0 0 32 32" aria-hidden="true">
      <circle className="tomato-skin" cx="16" cy="18" r="12" />
      <path
        className="tomato-leaf"
        d="M16 8.5Q20 5.5 24.5 8.5 21 10.2 18.6 10.2 20.5 12.5 20.3 15.5 17.4 14 16 11.8 14.6 14 11.7 15.5 11.5 12.5 13.4 10.2 11 10.2 7.5 8.5 12 5.5 16 8.5ZM15 9.5Q14.8 5.5 17 3L18.7 4.1Q17 6 17 9.5Z"
      />
    </svg>
  );
}
