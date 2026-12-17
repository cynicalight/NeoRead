package neoread

// A single paragraph's reason cannot explain a mixed batch.
func translationFailureDetail(items []TranslationBlock) string {
	var detail string
	for _, item := range items {
		if item.Conversion != "" || item.Status != "failed" {
			continue
		}
		if item.Error == "" || detail != "" && detail != item.Error {
			return "部分段落翻译失败，请查看各段提示"
		}
		detail = item.Error
	}
	return detail
}

// Only local messages may reach saved paragraphs, selection popovers and logs.
func translationFailure(err error) string {
	switch errorKind(err) {
	case ErrorContent:
		return "模型服务因内容安全策略停止翻译，请查看原文或联系服务商"
	case ErrorRefusal:
		return "模型拒绝翻译，未说明原因。请查看原文或联系服务商"
	case ErrorIncomplete:
		return "未收到模型的完整响应，请稍后重试"
	case ErrorOutput:
		return "译文达到模型输出上限，请缩短选区或分段翻译"
	case ErrorLimit, ErrorBusy:
		return "模型服务繁忙或请求过于频繁，请稍后重试"
	case ErrorNetwork:
		return "网络连接中断，请检查网络/代理后重试"
	case ErrorTimeout:
		return "翻译请求超时，请稍后重试"
	case ErrorCanceled:
		return "翻译已取消"
	case ErrorContext:
		return "翻译内容超过模型上下文上限，请缩短选区或分段翻译"
	case ErrorProtocol:
		return "模型响应格式无效，请检查模型协议后重试"
	case ErrorAuthentication, ErrorPermission:
		return "模型授权失效或权限不足，请检查连接"
	case ErrorBilling:
		return "模型额度不足，请检查余额或配额"
	case ErrorConfiguration, ErrorModel, ErrorCapability:
		return "翻译模型不可用，请检查模型设置"
	default:
		return "模型服务未能完成翻译，请稍后重试"
	}
}
