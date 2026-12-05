import Link from "next/link";

const PRODUCT_PATH = /(\/products\/[a-z0-9][a-z0-9-]*)/gi;

/** Plain text with whitespace preserved; /products/<slug> paths become links. */
export function MessageText({ text }: { text: string }) {
  const parts = text.split(PRODUCT_PATH);
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Link key={i} href={part} className="font-medium underline underline-offset-2">
            {part}
          </Link>
        ) : (
          part
        ),
      )}
    </span>
  );
}
