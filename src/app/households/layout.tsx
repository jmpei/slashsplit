import { SignedInHeader } from "../signed-in-header";

export default function Layout({ children }: LayoutProps<"/households">) {
  return (
    <>
      <SignedInHeader />
      {children}
    </>
  );
}
