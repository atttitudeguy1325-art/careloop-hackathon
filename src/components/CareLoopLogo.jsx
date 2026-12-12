export default function CareLoopLogo({ className = "h-8 w-8", title = "CareLoop" }) {
  return (
    <span className={`${className} relative inline-block shrink-0 overflow-hidden rounded-2xl bg-white`}>
      <img
        src="/careloop-logo.png"
        alt={title}
        className="absolute left-1/2 top-1/2 h-[160%] w-[160%] max-w-none -translate-x-1/2 -translate-y-1/2 object-cover"
      />
    </span>
  );
}
