import { PrimaryGradientButton } from "@obsidion/web-ds"

export const Primary = () => <PrimaryGradientButton title="Continue" trailingIcon="arrow-right" />

export const Dark = () => <PrimaryGradientButton title="Keep waiting" buttonStyle="dark" />

export const Loading = () => <PrimaryGradientButton title="Continue" isLoading />

export const Disabled = () => <PrimaryGradientButton title="Continue" trailingIcon="arrow-right" isDisabled />
