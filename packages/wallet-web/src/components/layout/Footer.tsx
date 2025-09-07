import classNames from "classnames"
import { aztecLogoDark, aztecLogoLight } from "@obsidion/front-core"

export function Footer({ isDarkMode }: { isDarkMode: boolean }) {
  return (
    <div className="flex justify-center items-center pb-4">
      <p
        className={classNames(
          "text-[16px] mr-[6px] opacity-50 cursor-pointer",
          isDarkMode ? "text-white" : "text-black",
        )}
      >
        Powered by
      </p>
      <img
        src={isDarkMode ? aztecLogoLight : aztecLogoDark}
        alt="Aztec logo"
        width={80}
        height={80}
      />
    </div>
  )
}
