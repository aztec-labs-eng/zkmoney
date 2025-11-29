import Svg, { Path, Circle } from "react-native-svg"

export const InfoCircle = ({ color = "#EFEFEF" }: { color?: string }) => {
  return (
    <Svg width="18" height="18" viewBox="0 0 18 18" fill="none">
      <Circle cx="9" cy="9" r="8" stroke={color} strokeWidth="1.5" />
      <Path
        d="M9 8.25V12.75"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <Circle cx="9" cy="5.625" r="0.75" fill={color} />
    </Svg>
  )
}
