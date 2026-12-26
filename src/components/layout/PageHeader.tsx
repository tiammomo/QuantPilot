import type { ReactNode } from "react"
import Image from "next/image"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { AuthUserMenu } from "@/components/auth/AuthUserMenu"
import { Button } from "@/components/ui/button"
import { ThemeToggle } from "@/components/ui/theme-toggle"
import { cn } from "@/lib/utils"
import { PlatformSwitcher } from "@/components/layout/PlatformSwitcher"

interface PageHeaderProps {
  title: string
  badge?: ReactNode
  subtitle?: string
  /** Right-side toolbar content: view switchers, refresh, actions */
  children?: ReactNode
  /** Replace default back-to-home link. Set to false to hide. */
  backHref?: string | false
  /** Keep the app bar on one row and hide secondary metadata on narrow screens. */
  compactOnMobile?: boolean
  /** Hide the shared account entry when the surrounding shell already provides one. */
  showAccount?: boolean
  className?: string
}

function PageHeader({
  title,
  badge,
  subtitle,
  children,
  backHref = "/",
  compactOnMobile = false,
  showAccount = true,
  className,
}: PageHeaderProps) {
  return (
    <header className={cn("platform-header", className)}>
      <div className={cn(
        "platform-inset flex min-h-16 w-full items-stretch justify-between gap-2 py-2.5 sm:min-h-[4.75rem] sm:gap-3 md:flex-row md:items-center",
        compactOnMobile ? "flex-row items-center" : "flex-col",
      )}>
        <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
          {backHref !== false && (
            <Button variant="ghost" size="icon" asChild className="shrink-0">
              <Link href={backHref} aria-label={backHref === "/" ? "返回研究工作台" : "返回上一页"}>
                <ArrowLeft className="h-5 w-5" />
              </Link>
            </Button>
          )}
          <Image src="/quantpilot-mark.svg" width={40} height={40} alt="" className="hidden shrink-0 sm:block" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold tracking-tight text-foreground min-[480px]:text-xl">
                {title}
              </h1>
              {badge && <span className={cn("shrink-0", compactOnMobile && "max-[639px]:hidden")}>{badge}</span>}
            </div>
            {subtitle && (
              <p className={cn(
                "mt-0.5 line-clamp-2 break-words text-[13px] leading-5 text-muted-foreground sm:text-sm",
                compactOnMobile && "max-[639px]:hidden",
              )}>{subtitle}</p>
            )}
          </div>
        </div>
        <div className={cn("flex flex-wrap items-center gap-1.5 sm:gap-2 lg:justify-end", compactOnMobile && "shrink-0 flex-nowrap")}>
          {children}
          <PlatformSwitcher />
          <div className={cn(compactOnMobile && "max-[359px]:hidden")}>
            <ThemeToggle compact />
          </div>
          {showAccount ? <AuthUserMenu variant="header" /> : null}
        </div>
      </div>
    </header>
  )
}

export { PageHeader }
export type { PageHeaderProps }
