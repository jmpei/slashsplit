import { SignedInHeader } from "../signed-in-header";

export default function Layout({ children }: LayoutProps<"/settings">) {
  return (
    <>
      <SignedInHeader />
      {children}
    </>
  );
}
