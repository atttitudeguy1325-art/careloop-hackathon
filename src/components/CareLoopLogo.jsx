export default function CareLoopLogo({ className = "h-8 w-8", title = "CareLoop" }) {
  return (
    <span className={`${className} relative inline-block shrink-0 bg-white`}>
      <img
        src="/careloop-logo-v3.png"
        alt={title}
        className="h-full w-full scale-125 object-contain"
      />
    </span>
  );
}
