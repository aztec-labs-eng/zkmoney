import classNames from "classnames"
import { aztecLogoDark, aztecLogoLight } from "src/assets"

export function Footer({ isDarkMode }: { isDarkMode: boolean }) {
  return (
    <div
      className={classNames(
        isDarkMode ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]" : "bg-primary/5",
      )}
    >
      <div className="flex justify-center items-center p-5">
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
    </div>
  )
}
