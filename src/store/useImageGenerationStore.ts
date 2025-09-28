import { create } from "zustand";
import { useWordsStore } from "./useWordsStore";
import { useCategoriesStore } from "./useCategoriesStore";

type IconStatus = "idle" | "queued" | "generating" | "success" | "error";

type IconTargetType = "word" | "category";

const FALLBACK_SIZES: Record<string, string> = {
  "gpt-image-1": "1024x1024",
};

type WordQueueItem = {
  type: "word";
  wordId: number;
  label: string;
  style: string;
  force?: boolean;
};

type CategoryQueueItem = {
  type: "category";
  categoryId: number;
  label: string;
  style: string;
  force?: boolean;
};

type QueueItem = WordQueueItem | CategoryQueueItem;

type IconJob = {
  targetType: IconTargetType;
  targetId: number;
  label: string;
  style: string;
  status: IconStatus;
  attempts: number;
  error?: string | null;
  imageUrl?: string;
  updatedAt: number;
};

type IconCacheEntry = {
  targetType: IconTargetType;
  label: string;
  style: string;
  imageUrl: string;
  cachedAt: number;
};

type ImageGenerationState = {
  queue: QueueItem[];
  jobs: Record<string, IconJob>;
  cache: Record<string, IconCacheEntry>;
  isProcessing: boolean;
  defaultStyle: string;
  setDefaultStyle: (style: string) => void;
  enqueueWords: (
    words: Array<{ wordId: number; word: string }>,
    options?: { style?: string; force?: boolean },
  ) => void;
  enqueueCategories: (
    categories: Array<{ categoryId: number; name: string }>,
    options?: { style?: string; force?: boolean },
  ) => void;
  regenerateWord: (wordId: number, word: string, options?: { style?: string }) => void;
  regenerateCategory: (categoryId: number, name: string, options?: { style?: string }) => void;
  clearJob: (targetType: IconTargetType, targetId: number) => void;
  processNext: () => Promise<void>;
};

const DEFAULT_STYLE = "minimalist flat vector icon with bold outline and soft shadows";

const resolveConfig = () => {
  const config = globalThis.ywConfig?.ai_config?.vocab_image;
  if (!config) {
    throw new Error("API Error - Image config 'vocab_image' not found");
  }
  return config;
};

const selectResponseFormat = (config: Record<string, any>) => {
  if (config.response_format) return config.response_format;
  return config.model === "gpt-image-1" ? "b64_json" : "url";
};

const buildPrompt = (label: string, style: string, config: Record<string, any>) => {
  if (config.prompt_template && typeof config.prompt_template === "function") {
    console.log("🧩 Building prompt from template", { label, style });
    return config.prompt_template({ word: label, style });
  }
  return `Create a ${style} icon illustrating "${label}".`;
};

const buildCacheKey = (targetType: IconTargetType, label: string, style: string) =>
  `${targetType}:${label.toLowerCase()}|${style.toLowerCase()}`;

const jobKeyForTarget = (targetType: IconTargetType, targetId: number) =>
  `${targetType}-${targetId}`;

export const useImageGenerationStore = create<ImageGenerationState>((set, get) => ({
  queue: [],
  jobs: {},
  cache: {},
  isProcessing: false,
  defaultStyle: DEFAULT_STYLE,
  setDefaultStyle(style) {
    set({ defaultStyle: style.trim() || DEFAULT_STYLE });
  },
  enqueueWords(words, options) {
    const style = options?.style?.trim() || get().defaultStyle;
    const force = options?.force ?? false;
    if (!words.length) return;

    const { cache, jobs } = get();
    const newQueueItems: QueueItem[] = [];
    const updatedJobs: Record<string, IconJob> = { ...jobs };

    words.forEach(({ wordId, word }) => {
      const trimmedWord = word?.trim();
      if (!trimmedWord) return;

      const cacheKey = buildCacheKey("word", trimmedWord, style);
      const jobKey = jobKeyForTarget("word", wordId);
      const existingJob = jobs[jobKey];

      if (!force && existingJob && (existingJob.status === "queued" || existingJob.status === "generating")) {
        return;
      }

      const currentWord = useWordsStore.getState().items.find((item) => item.id === wordId);
      if (!force && currentWord?.wordIconKey) {
        updatedJobs[jobKey] = {
          targetType: "word",
          targetId: wordId,
          label: trimmedWord,
          style,
          status: "success",
          attempts: existingJob?.attempts ?? 0,
          error: null,
          imageUrl: currentWord.wordIconKey,
          updatedAt: Date.now(),
        };
        return;
      }

      const cached = cache[cacheKey];
      if (!force && cached) {
        console.log("♻️ Reusing cached icon", { word: trimmedWord, style });
        useWordsStore.getState().setGeneratedIcon(wordId, cached.imageUrl, {
          strategy: "cache",
          style,
        });
        updatedJobs[jobKey] = {
          targetType: "word",
          targetId: wordId,
          label: trimmedWord,
          style,
          status: "success",
          attempts: existingJob?.attempts ?? 0,
          error: null,
          imageUrl: cached.imageUrl,
          updatedAt: Date.now(),
        };
        return;
      }

      newQueueItems.push({ type: "word", wordId, label: trimmedWord, style, force });
      updatedJobs[jobKey] = {
        targetType: "word",
        targetId: wordId,
        label: trimmedWord,
        style,
        status: "queued",
        attempts: existingJob?.attempts ?? 0,
        error: null,
        imageUrl: existingJob?.imageUrl,
        updatedAt: Date.now(),
      };
    });

    if (!newQueueItems.length) {
      set(() => ({ jobs: updatedJobs }));
      return;
    }

    set((state) => ({
      queue: [...state.queue, ...newQueueItems],
      jobs: updatedJobs,
    }));

    void get().processNext();
  },
  enqueueCategories(categories, options) {
    const style = options?.style?.trim() || get().defaultStyle;
    const force = options?.force ?? false;
    if (!categories.length) return;

    const { cache, jobs } = get();
    const categoriesState = useCategoriesStore.getState();
    const newQueueItems: QueueItem[] = [];
    const updatedJobs: Record<string, IconJob> = { ...jobs };

    categories.forEach(({ categoryId, name }) => {
      const trimmedName = name?.trim();
      if (!trimmedName) return;

      const cacheKey = buildCacheKey("category", trimmedName, style);
      const jobKey = jobKeyForTarget("category", categoryId);
      const existingJob = jobs[jobKey];

      if (!force && existingJob && (existingJob.status === "queued" || existingJob.status === "generating")) {
        return;
      }

      const categoryRecord = categoriesState.items.find((category) => category.id === categoryId);
      if (!force && categoryRecord?.icon_key) {
        useWordsStore.getState().setCategoryIconForWords(categoryId, categoryRecord.icon_key);
        updatedJobs[jobKey] = {
          targetType: "category",
          targetId: categoryId,
          label: trimmedName,
          style,
          status: "success",
          attempts: existingJob?.attempts ?? 0,
          error: null,
          imageUrl: categoryRecord.icon_key,
          updatedAt: Date.now(),
        };
        return;
      }

      const cached = cache[cacheKey];
      if (!force && cached) {
        console.log("♻️ Reusing cached category icon", { category: trimmedName, style });
        useCategoriesStore.getState().setCategoryIcon(categoryId, cached.imageUrl);
        useWordsStore.getState().setCategoryIconForWords(categoryId, cached.imageUrl);
        updatedJobs[jobKey] = {
          targetType: "category",
          targetId: categoryId,
          label: trimmedName,
          style,
          status: "success",
          attempts: existingJob?.attempts ?? 0,
          error: null,
          imageUrl: cached.imageUrl,
          updatedAt: Date.now(),
        };
        return;
      }

      newQueueItems.push({ type: "category", categoryId, label: trimmedName, style, force });
      updatedJobs[jobKey] = {
        targetType: "category",
        targetId: categoryId,
        label: trimmedName,
        style,
        status: "queued",
        attempts: existingJob?.attempts ?? 0,
        error: null,
        imageUrl: existingJob?.imageUrl,
        updatedAt: Date.now(),
      };
    });

    if (!newQueueItems.length) {
      set(() => ({ jobs: updatedJobs }));
      return;
    }

    set((state) => ({
      queue: [...state.queue, ...newQueueItems],
      jobs: updatedJobs,
    }));

    void get().processNext();
  },
  regenerateWord(wordId, word, options) {
    const style = options?.style?.trim() || get().defaultStyle;
    get().enqueueWords([{ wordId, word }], { style, force: true });
  },
  regenerateCategory(categoryId, name, options) {
    const style = options?.style?.trim() || get().defaultStyle;
    get().enqueueCategories([{ categoryId, name }], { style, force: true });
  },
  clearJob(targetType, targetId) {
    const jobKey = jobKeyForTarget(targetType, targetId);
    set((state) => {
      const nextJobs = { ...state.jobs };
      delete nextJobs[jobKey];
      return { jobs: nextJobs };
    });
  },
  async processNext() {
    const state = get();
    if (state.isProcessing || state.queue.length === 0) {
      return;
    }

    const queueItem = state.queue[0];
    const jobKey =
      queueItem.type === "word"
        ? jobKeyForTarget("word", queueItem.wordId)
        : jobKeyForTarget("category", queueItem.categoryId);

    set((prev) => ({
      isProcessing: true,
      jobs: {
        ...prev.jobs,
        [jobKey]: {
          targetType: queueItem.type,
          targetId: queueItem.type === "word" ? queueItem.wordId : queueItem.categoryId,
          label: queueItem.label,
          style: queueItem.style,
          status: "generating",
          attempts: (prev.jobs[jobKey]?.attempts ?? 0) + 1,
          error: null,
          imageUrl: prev.jobs[jobKey]?.imageUrl,
          updatedAt: Date.now(),
        },
      },
    }));

    let imageUrl: string | undefined;
    let errorMessage: string | null = null;
    let requestBody: Record<string, unknown> | null = null;

    try {
      const config = resolveConfig();
      const prompt = buildPrompt(queueItem.label, queueItem.style, config);
      const responseFormat = selectResponseFormat(config);
      const body: Record<string, unknown> = {
        model: config.model,
        prompt,
        response_format: responseFormat,
      };

      if (config.n) {
        body.n = config.n;
      }

      if (config.size) {
        body.size = config.size;
      } else if (FALLBACK_SIZES[config.model]) {
        body.size = FALLBACK_SIZES[config.model];
      }

      if (config.quality && config.model === "gpt-image-1") {
        body.quality = config.quality;
      }

      if (config.model === "gpt-image-1") {
        body.background = "transparent";
        body.output_format = "png";
      }

      requestBody = body;

      console.log("🎨 Preparing AI image request", {
        target: queueItem.label,
        style: queueItem.style,
        model: config.model,
        body,
      });

      const startTime = Date.now();

      const response = await fetch("https://api.youware.com/public/v1/ai/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sk-YOUWARE",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const fallbackText = await response.text().catch(() => "");
        let errorData: unknown = fallbackText;
        try {
          errorData = fallbackText ? JSON.parse(fallbackText) : fallbackText;
        } catch (parseError) {
          // ignore parse failure, keep raw text
        }
        console.error("❌ API Error - Image generation request failed", {
          status: response.status,
          statusText: response.statusText,
          errorData,
        });

        if (
          response.status === 400 &&
          typeof errorData === "object" &&
          errorData !== null &&
          "error" in errorData &&
          typeof (errorData as any).error?.message === "string" &&
          (errorData as any).error.message.includes("Supported values are")
        ) {
          const fallbackSize = FALLBACK_SIZES[config.model];
          if (fallbackSize && body.size !== fallbackSize) {
            console.warn("📐 Adjusting image size to supported value", {
              previousSize: body.size,
              fallbackSize,
            });
            body.size = fallbackSize;
            await new Promise((resolve) => setTimeout(resolve, 250));
            set((prev) => ({
              queue: [queueItem, ...prev.queue.slice(1)],
              isProcessing: false,
              jobs: {
                ...prev.jobs,
                [jobKey]: {
                  ...prev.jobs[jobKey],
                  status: "queued",
                  updatedAt: Date.now(),
                },
              },
            }));
            return;
          }
        }

        throw new Error(
          `API Error - Image generation request failed: ${response.status} ${response.statusText || ""} ${
            typeof errorData === "object" ? JSON.stringify(errorData) : String(errorData)
          }`.trim(),
        );
      }

      const data = await response.json();

      console.log("✅ AI API Response (Image)", {
        target: queueItem.label,
        style: queueItem.style,
        processingTime: `${Date.now() - startTime}ms`,
        responseFormat,
        imagesReturned: data?.data?.length ?? 0,
      });

      const firstImage = data?.data?.[0];
      if (!firstImage) {
        throw new Error("API Error - Invalid response format from image generation");
      }

      imageUrl = firstImage.b64_json
        ? `data:image/png;base64,${firstImage.b64_json}`
        : firstImage.url;

      if (!imageUrl) {
        throw new Error("API Error - No image URL returned by provider");
      }

      if (queueItem.type === "word") {
        useWordsStore.getState().setGeneratedIcon(queueItem.wordId, imageUrl, {
          strategy: "ai",
          style: queueItem.style,
        });
      } else {
        useCategoriesStore.getState().setCategoryIcon(queueItem.categoryId, imageUrl);
        useWordsStore.getState().setCategoryIconForWords(queueItem.categoryId, imageUrl);
      }

      const cacheKey = buildCacheKey(queueItem.type, queueItem.label, queueItem.style);
      set((prev) => ({
        cache: {
          ...prev.cache,
          [cacheKey]: {
            targetType: queueItem.type,
            label: queueItem.label,
            style: queueItem.style,
            imageUrl: imageUrl as string,
            cachedAt: Date.now(),
          },
        },
      }));
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "API Error - Unknown error during image generation";
      errorMessage = message;
      console.error("❌ API Error - Image generation failed", {
        target: queueItem.label,
        style: queueItem.style,
        requestBody,
        error: message,
      });
    }

    set((prev) => {
      const [, ...restQueue] = prev.queue;
      return {
        queue: restQueue,
        isProcessing: false,
        jobs: {
          ...prev.jobs,
          [jobKey]: {
            ...prev.jobs[jobKey],
            status: errorMessage ? "error" : "success",
            error: errorMessage,
            imageUrl: imageUrl ?? prev.jobs[jobKey]?.imageUrl,
            updatedAt: Date.now(),
          },
        },
      };
    });

    void get().processNext();
  },
}));
