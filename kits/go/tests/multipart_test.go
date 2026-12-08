// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013
package sdkruntime

import (
	"errors"
	"regexp"
	"strings"
	"testing"
)

func TestMultipartEncodesFieldsAndFilesInOrder(t *testing.T) {
	form := MultipartForm{}.Field("title", "Q4 \u00fc").File("report", `q4 "final".csv`, "text/csv", []byte("a,b\r\n1,2"))
	want := "--b0undary\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nQ4 \u00fc\r\n" +
		"--b0undary\r\nContent-Disposition: form-data; name=\"report\"; filename=\"q4 %22final%22.csv\"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n" +
		"--b0undary--\r\n"
	if got := string(form.Encode("b0undary")); got != want {
		t.Fatalf("got %q", got)
	}
}

func TestMultipartFormIsImmutableAndBoundariesAreRandom(t *testing.T) {
	empty := MultipartForm{}
	one := empty.Field("a", "1")
	if len(empty.Parts) != 0 || len(one.Parts) != 1 {
		t.Fatal(empty, one)
	}
	first := MultipartBoundary()
	if !regexp.MustCompile(`^sdkloom-[0-9a-f-]{36}$`).MatchString(first) || first == MultipartBoundary() {
		t.Fatal(first)
	}
}

var typedParts = []PartSpec{{Name: "caption", Optional: true}, {Name: "file", File: true, ContentType: "text/csv"}}

func TestATypedFormIsCheckedRequiredPartsFilesAndFieldsAndUnknownParts(t *testing.T) {
	ok := MultipartForm{}.File("file", "a.csv", "text/csv", nil)
	if _, err := CheckParts(ok, typedParts); err != nil {
		t.Fatal(err)
	}
	for want, form := range map[string]MultipartForm{
		"part file is required":                  MultipartForm{}.Field("caption", "x"),
		"part extra is not one of caption, file": ok.Field("extra", "x"),
		"part file must be a file":               MultipartForm{}.Field("file", "x"),
		"part caption is a text field":           MultipartForm{}.File("caption", "c.txt", "text/plain", nil).File("file", "a.csv", "text/csv", nil),
	} {
		_, err := CheckParts(form, typedParts)
		var argument *ArgumentError
		if !errors.As(err, &argument) || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v", want, err)
		}
	}
}

func TestAFileWithoutAContentTypeTakesTheOneItsPartDeclares(t *testing.T) {
	form := MultipartForm{Parts: []MultipartPart{{Name: "file", Filename: "a.csv"}}}

	checked, err := CheckParts(form, typedParts)
	other, _ := CheckParts(MultipartForm{}.File("file", "a.csv", "text/plain", nil), typedParts)
	if err != nil || checked.Parts[0].ContentType != "text/csv" || other.Parts[0].ContentType != "text/plain" {
		t.Fatal(checked, err, other)
	}
}
