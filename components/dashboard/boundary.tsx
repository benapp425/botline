"use client";

import { Component, type ReactNode } from "react";
import { AppError } from "@/components/app-error";

/** Catches a render error in the dashboard shell (it lives in the layout, so app/dashboard/error.tsx cannot). */
export class DashboardBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <AppError title="The Dashboard Stopped" onRetry={() => this.setState({ failed: false })} />;
    return this.props.children;
  }
}
