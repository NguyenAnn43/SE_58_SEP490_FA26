/**
 * Bộ phân loại ảnh món ăn — HỌC CÓ GIÁM SÁT trên vector đặc trưng (embedding) do MobileNet V2
 * (chạy trên trình duyệt) trích ra từ ảnh đã được admin GÁN NHÃN.
 *
 * Mô hình: hồi quy softmax đa lớp (multinomial logistic regression)
 *   z = (x - mean) / std             chuẩn hoá z-score theo từng chiều (tính trên tập train)
 *   p = softmax(W·z + b)             W: K×D, b: K
 * Huấn luyện: mini-batch SGD + momentum, L2 regularization, trọng số lớp nghịch đảo tần suất
 * (lớp ít ảnh không bị lấn át), dừng sớm khi loss không giảm.
 * Đánh giá: tách tập validation phân tầng THEO ẢNH (các bản tăng cường của cùng 1 ảnh luôn cùng phía,
 * tránh rò rỉ dữ liệu), sau đó huấn luyện lại trên TOÀN BỘ dữ liệu để dùng thật.
 *
 * Toàn bộ là JS thuần (không phụ thuộc native) — chạy trong worker_threads để không chặn server.
 */

const l2normalize = (v) => {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    const n = Math.sqrt(s) || 1;
    const out = new Float64Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
    return out;
};

const cosine = (a, b) => {
    let dot = 0; let na = 0; let nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return dot / ((Math.sqrt(na) * Math.sqrt(nb)) || 1);
};

/** RNG có seed → kết quả huấn luyện lặp lại được */
const mulberry32 = (seed) => () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const shuffle = (arr, rand) => {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
};

const softmaxInPlace = (logits) => {
    let max = -Infinity;
    for (let k = 0; k < logits.length; k++) if (logits[k] > max) max = logits[k];
    let sum = 0;
    for (let k = 0; k < logits.length; k++) { logits[k] = Math.exp(logits[k] - max); sum += logits[k]; }
    for (let k = 0; k < logits.length; k++) logits[k] /= sum;
    return logits;
};

const computeStats = (vectors, D) => {
    const mean = new Float64Array(D);
    const std = new Float64Array(D);
    for (const v of vectors) for (let d = 0; d < D; d++) mean[d] += v[d];
    for (let d = 0; d < D; d++) mean[d] /= vectors.length;
    for (const v of vectors) for (let d = 0; d < D; d++) std[d] += (v[d] - mean[d]) ** 2;
    for (let d = 0; d < D; d++) std[d] = Math.max(Math.sqrt(std[d] / vectors.length), 1e-3);
    return { mean, std };
};

const standardize = (v, mean, std) => {
    const out = new Float64Array(v.length);
    for (let d = 0; d < v.length; d++) out[d] = (v[d] - mean[d]) / std[d];
    return out;
};

/**
 * @param {Float64Array[]} X  vector đã chuẩn hoá
 * @param {number[]} y        chỉ số lớp
 */
const trainSoftmax = (X, y, K, D, {
    // l2 = 0.03: thử nghiệm leave-one-out trên ảnh thực đơn — giữ nguyên độ chính xác, bớt "tự tin thái quá"
    epochs = 120, lr = 0.05, momentum = 0.9, l2 = 0.03, batchSize = 32, seed = 42, patience = 15,
} = {}) => {
    const rand = mulberry32(seed);
    const W = new Float64Array(K * D);
    const b = new Float64Array(K);
    const vW = new Float64Array(K * D);
    const vb = new Float64Array(K);
    const gW = new Float64Array(K * D);
    const gb = new Float64Array(K);
    const logits = new Float64Array(K);

    // Trọng số lớp: lớp ít mẫu được nhân lên để không bị lớp đông mẫu lấn át
    const counts = new Array(K).fill(0);
    y.forEach((c) => { counts[c] += 1; });
    const classWeight = counts.map((c) => (c ? X.length / (K * c) : 0));

    const order = X.map((_, i) => i);
    let best = Infinity;
    let stale = 0;
    let epochsRun = 0;
    let lastLoss = 0;

    for (let epoch = 0; epoch < epochs; epoch++) {
        shuffle(order, rand);
        let lossSum = 0;
        for (let start = 0; start < order.length; start += batchSize) {
            const batch = order.slice(start, start + batchSize);
            gW.fill(0);
            gb.fill(0);
            for (const i of batch) {
                const x = X[i];
                for (let k = 0; k < K; k++) {
                    let s = b[k];
                    const off = k * D;
                    for (let d = 0; d < D; d++) s += W[off + d] * x[d];
                    logits[k] = s;
                }
                softmaxInPlace(logits);
                const w = classWeight[y[i]];
                lossSum += -Math.log(Math.max(logits[y[i]], 1e-12)) * w;
                for (let k = 0; k < K; k++) {
                    const g = (logits[k] - (k === y[i] ? 1 : 0)) * w;
                    if (g === 0) continue;
                    gb[k] += g;
                    const off = k * D;
                    for (let d = 0; d < D; d++) gW[off + d] += g * x[d];
                }
            }
            const scale = 1 / batch.length;
            for (let j = 0; j < W.length; j++) {
                vW[j] = momentum * vW[j] - lr * (gW[j] * scale + l2 * W[j]);
                W[j] += vW[j];
            }
            for (let k = 0; k < K; k++) {
                vb[k] = momentum * vb[k] - lr * gb[k] * scale;
                b[k] += vb[k];
            }
        }
        epochsRun = epoch + 1;
        lastLoss = lossSum / X.length;
        if (lastLoss < best - 1e-4) { best = lastLoss; stale = 0; } else if (++stale >= patience) break;
    }
    return { W, b, epochs: epochsRun, loss: lastLoss };
};

const predictProbs = (model, vector) => {
    const { W, b, mean, std, K, D } = model;
    const z = standardize(l2normalize(vector), mean, std);
    const logits = new Float64Array(K);
    for (let k = 0; k < K; k++) {
        let s = b[k];
        const off = k * D;
        for (let d = 0; d < D; d++) s += W[off + d] * z[d];
        logits[k] = s;
    }
    return softmaxInPlace(logits);
};

/** Trung bình xác suất trên nhiều góc nhìn của cùng một ảnh (test-time augmentation) */
const predictViews = (model, views) => {
    const acc = new Float64Array(model.K);
    views.forEach((v) => {
        const p = predictProbs(model, v);
        for (let k = 0; k < model.K; k++) acc[k] += p[k] / views.length;
    });
    return acc;
};

const fitOnSamples = (samples, K, D, opts) => {
    const vectors = [];
    const y = [];
    samples.forEach((s) => s.views.forEach((v) => { vectors.push(v); y.push(s.classIndex); }));
    const { mean, std } = computeStats(vectors, D);
    const X = vectors.map((v) => standardize(v, mean, std));
    const trained = trainSoftmax(X, y, K, D, opts);
    return { ...trained, mean, std, K, D, vectors: vectors.length };
};

const accuracyOn = (model, samples) => {
    let top1 = 0;
    let top3 = 0;
    const perClass = new Map();
    samples.forEach((s) => {
        const p = Array.from(predictViews(model, s.views));
        const ranked = p.map((v, k) => [v, k]).sort((a, b) => b[0] - a[0]).map(([, k]) => k);
        const ok = ranked[0] === s.classIndex;
        if (ok) top1 += 1;
        if (ranked.slice(0, 3).includes(s.classIndex)) top3 += 1;
        const c = perClass.get(s.classIndex) || { total: 0, correct: 0 };
        c.total += 1;
        if (ok) c.correct += 1;
        perClass.set(s.classIndex, c);
    });
    return { top1: samples.length ? top1 / samples.length : null, top3: samples.length ? top3 / samples.length : null, perClass };
};

/**
 * @param {{ classes: {id, name}[], samples: { classIndex, views: number[][] }[], dim, valRatio?, seed?, epochs? }} data
 */
const trainAndEvaluate = ({ classes, samples, dim, valRatio = 0.2, seed = 42, epochs, l2, lr }) => {
    const K = classes.length;
    const D = dim;
    const opts = { seed, ...(epochs ? { epochs } : {}), ...(l2 != null ? { l2 } : {}), ...(lr != null ? { lr } : {}) };
    const prepared = samples.map((s) => ({ classIndex: s.classIndex, views: s.views.map(l2normalize) }));

    // Tách validation phân tầng: lớp có ≥ 2 ảnh mới giữ lại ~20% (ít nhất 1 ảnh) để đánh giá
    const rand = mulberry32(seed);
    const train = [];
    const val = [];
    for (let k = 0; k < K; k++) {
        const ofClass = shuffle(prepared.filter((s) => s.classIndex === k), rand);
        const nVal = ofClass.length >= 2 ? Math.max(1, Math.round(ofClass.length * valRatio)) : 0;
        val.push(...ofClass.slice(0, nVal));
        train.push(...ofClass.slice(nVal));
    }

    let evaluation = { top1: null, top3: null, perClass: new Map() };
    let trainAcc = null;
    if (val.length) {
        const evalModel = fitOnSamples(train, K, D, opts);
        evaluation = accuracyOn(evalModel, val);
        trainAcc = accuracyOn(evalModel, train).top1;
    }

    // Mô hình dùng thật: học trên toàn bộ dữ liệu đã gán nhãn
    const finalModel = fitOnSamples(prepared, K, D, opts);
    if (trainAcc == null) trainAcc = accuracyOn(finalModel, prepared).top1;

    const perClass = classes.map((c, k) => {
        const total = prepared.filter((s) => s.classIndex === k).length;
        const ev = evaluation.perClass.get(k);
        return { label: c.id, name: c.name, samples: total, val: ev?.total || 0, correct: ev?.correct || 0 };
    });

    return {
        K,
        D,
        W: Array.from(finalModel.W),
        b: Array.from(finalModel.b),
        mean: Array.from(finalModel.mean),
        std: Array.from(finalModel.std),
        metrics: {
            trainAccuracy: trainAcc,
            valAccuracy: evaluation.top1,
            valTop3Accuracy: evaluation.top3,
            trainSamples: train.length,
            valSamples: val.length,
            totalSamples: prepared.length,
            vectors: finalModel.vectors,
            epochs: finalModel.epochs,
            finalLoss: finalModel.loss,
            perClass,
        },
    };
};

/** Chuyển document mô hình trong DB sang dạng tính toán nhanh */
const toRuntimeModel = (doc) => {
    const K = doc.classes.length;
    const D = doc.dim;
    const W = new Float64Array(K * D);
    doc.weights.forEach((row, k) => { for (let d = 0; d < D; d++) W[k * D + d] = row[d]; });
    return {
        K, D, W,
        b: Float64Array.from(doc.bias),
        mean: Float64Array.from(doc.mean),
        std: Float64Array.from(doc.std),
    };
};

module.exports = {
    l2normalize, cosine, trainSoftmax, trainAndEvaluate, predictProbs, predictViews, toRuntimeModel,
};
