export default function CareLoopLogo({ className = "h-8 w-8", title = "CareLoop" }) {
  return (
    <svg className={className} viewBox="0 0 64 64" role="img" aria-label={title} fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M10.5 37.5a23 23 0 0 1 43-11" stroke="#8BAF91" strokeWidth="7" strokeLinecap="round" />
      <path d="M11.5 42.5A23 23 0 0 0 51 50" stroke="#15583F" strokeWidth="7" strokeLinecap="round" />
      <g transform="rotate(-43 32 32)">
        <rect x="24" y="17" width="16" height="30" rx="8" fill="#15583F" stroke="#FFF9EF" strokeWidth="2.5" />
        <path d="M25.25 32h13.5v7.75a6.75 6.75 0 0 1-13.5 0V32Z" fill="#E77D63" />
      </g>
    </svg>
  );
}
