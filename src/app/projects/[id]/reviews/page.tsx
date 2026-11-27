"use client";

import { Suspense, use } from "react";
import CodeReviewView from "@/components/reviews/code-review-view";

type Params = Promise<{ id: string }>;

// With Cache Components, reading params must happen under a Suspense boundary.
function Content({ params }: { params: Params }) {
  const { id } = use(params);
  return <CodeReviewView projectId={id} />;
}

export default function ProjectReviewsPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<div className="h-full w-full" />}>
      <Content params={params} />
    </Suspense>
  );
}
