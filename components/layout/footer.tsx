import Link from "next/link";
import { Mail, MapPin, Phone } from "lucide-react";
import { HideForAdmin } from "@/components/auth/hide-for-admin";
import { FacebookIcon, InstagramIcon, TiktokIcon } from "./social-icons";

const SOCIAL = [
  { label: "Instagram", href: "https://instagram.com", Icon: InstagramIcon },
  { label: "Facebook", href: "https://facebook.com", Icon: FacebookIcon },
  { label: "TikTok", href: "https://tiktok.com", Icon: TiktokIcon },
];

export function Footer() {
  return (
    <footer className="bg-brand text-white">
      <div className="mx-auto grid max-w-5xl gap-8 px-4 py-10 text-center sm:grid-cols-3">
        <section aria-labelledby="footer-about">
          <h2 id="footer-about" className="text-base font-semibold">
            Pasabuy
          </h2>
          <p className="mt-3 text-sm text-white/80">
            Good finds, delivered to your door.
          </p>
          <ul className="mt-3 flex flex-col gap-1.5 text-sm">
            <li>
              <Link href="/products" className="hover:underline">
                Shop all products
              </Link>
            </li>
            <HideForAdmin>
              <li>
                <Link href="/orders" className="hover:underline">
                  My account
                </Link>
              </li>
            </HideForAdmin>
          </ul>
        </section>

        <section aria-labelledby="footer-contact">
          <h2 id="footer-contact" className="text-base font-semibold">
            Contact us
          </h2>
          <ul className="mt-3 flex flex-col items-center gap-2 text-sm text-white/90">
            <li className="flex items-center gap-2">
              <Mail aria-hidden className="size-4" />
              <a href="mailto:hello@pasabuy.example" className="hover:underline">
                hello@pasabuy.example
              </a>
            </li>
            <li className="flex items-center gap-2">
              <Phone aria-hidden className="size-4" />
              <a href="tel:+63000000000" className="hover:underline">
                +63 000 000 0000
              </a>
            </li>
            <li className="flex items-center gap-2">
              <MapPin aria-hidden className="size-4" />
              <span>Manila, Philippines</span>
            </li>
          </ul>
        </section>

        <section aria-labelledby="footer-social">
          <h2 id="footer-social" className="text-base font-semibold">
            Follow us
          </h2>
          <ul className="mt-3 flex justify-center gap-3">
            {SOCIAL.map(({ label, href, Icon }) => (
              <li key={label}>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={label}
                  className="inline-flex size-10 items-center justify-center rounded-md bg-white/10 transition-colors hover:bg-white/20"
                >
                  <Icon className="size-5" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <div className="border-t border-white/20 py-4 text-center text-xs text-white/70">
        Pasabuy. All rights reserved.
      </div>
    </footer>
  );
}
