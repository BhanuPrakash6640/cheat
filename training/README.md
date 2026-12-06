# DSA fine-tune (Java)

Teaches the local model to answer DSA problems in one consistent format:

```
**Approach (Technique):** 1-3 sentences
**Complexity:** Time O(..), Space O(..)
```java
class Solution { ... }
```
```

## Pipeline
1. **Data:** `build_dataset.py` turns [doocs/leetcode](https://github.com/doocs/leetcode) (CC BY-SA 4.0) into ~2.5k chat examples (+100 held out). The data is built at training time and never committed or redistributed.
   - each example uses *exactly* the system prompt and user prompt that the app sends at runtime (`local-ai.js`, `main.js`), so the training format matches real usage
   - LaTeX and HTML are cleaned to plain text, and complexity is parsed with balanced brackets
2. **Train:** `finetune_dsa_kaggle.ipynb` runs on a free Kaggle T4. Qwen3.5-4B with a 16-bit LoRA (r=16; 4-bit QLoRA isn't recommended for Qwen3.5), 1 epoch, loss on the answers only.
3. **Evaluate:** the same 30 held-out problems before and after training:
   - follows the format?
   - does the Java compile (`javac` with stubbed `ListNode`/`TreeNode`)?
   - does the time complexity match the reference?

   The scorer was checked on the reference answers: 100% format, 97% compile (the ceiling), 100% complexity.
4. **Export:** 4-bit `Q4_K_M` GGUF, about 2.7GB. It fits a 4GB GPU, like the base model.

## Run it
1. kaggle.com → Create → **Import Notebook** → upload `finetune_dsa_kaggle.ipynb`
2. Settings: **GPU T4 x1**, **Internet on** (needs a phone-verified Kaggle account) → **Run All**
3. Output tab → download `mini-overlay-dsa-java-Q4_K_M.gguf` and `eval_report.md`
4. Double-click `install-finetuned.bat` and restart the app

The app automatically uses the fine-tuned file if it's present and falls back to the base model otherwise.
